/**
 * The name check for a proposed mail. Sessions are dictated to, so names in
 * them are often misspelled; every first name and surname in a mail needs a
 * written source that is not dictation, or the mail never reaches the
 * reader's card.
 *
 * Pure parts: reading the `names` and `not_names` arguments, the evidence a
 * message gives, matching a name against it, and finding the capitalised
 * words a mail leaves uncovered. `checkMailNames` fetches the mail sources
 * and answers the problems in one text, or null when the mail may be shown.
 */

import { failureText, type GmailClient } from "./gmail";
import type { GmailMessage, GmailThread, Part } from "./gmail-types";
import { decodeEncodedWords, headerValue, htmlToText, parseAddresses } from "./mime";
import type { Args } from "./tool-kit";

/** Where a name was written down, other than in dictation. */
export type NameSource =
  | { kind: "mail"; id: string }
  | { kind: "other"; where: string }
  | { kind: "reader" };

export type NameEntry = { name: string; source: NameSource };

const NAME_SOURCES = `{ kind: "mail", id } (a thread or message id of this mailbox, which the tool opens and checks), { kind: "other", where } (a written source outside the mailbox: say exactly which HubSpot record, calendar event, LinkedIn profile or web page), or { kind: "reader" } (the reader picked or typed this spelling in answer to a question about it, never a dictated message)`;

export const NAMES_PROPERTY = {
  type: "array",
  description: `Every first name and surname in the mail (greeting, body, subject, recipients), each with its written source; [] when the mail has no names. Dictation is never a source. A source is ${NAME_SOURCES}.`,
  items: {
    type: "object",
    properties: {
      name: { type: "string", description: 'The name as written, e.g. "Anna Svensson".' },
      source: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["mail", "other", "reader"] },
          id: { type: "string", description: 'For kind "mail": the thread or message id.' },
          where: {
            type: "string",
            description: 'For kind "other": exactly which record, event, profile or page.',
          },
        },
        required: ["kind"],
        additionalProperties: false,
      },
    },
    required: ["name", "source"],
    additionalProperties: false,
  },
};

export const NOT_NAMES_PROPERTY = {
  type: "array",
  items: { type: "string" },
  description:
    "Capitalised words in the mail that are not people's names: companies, products, places, German nouns. Never a person's name.",
};

/** Weekdays and months in Swedish, English and German (and short forms): never names. */
const CALENDAR_WORDS = new Set(
  [
    "monday mon tuesday tue tues wednesday wed thursday thu thur thurs friday fri saturday sat sunday sun",
    "måndag mån tisdag tis onsdag ons torsdag tors fredag fre lördag lör söndag sön",
    "montag dienstag mittwoch donnerstag freitag samstag sonnabend sonntag",
    "january jan february feb march mar april apr may june jun july jul august aug september sep sept october oct november nov december dec",
    "januari februari mars maj juni juli augusti oktober",
    "januar märz mai dezember",
  ]
    .join(" ")
    .split(" "),
);

/**
 * Function words, greetings and sign-offs in Swedish, English and German. They
 * are skipped only where a sentence or line starts (and in the run of such
 * words after it, as in "Guten Morgen" or "Best Regards"), so a name after a
 * greeting or one that starts a sentence is still checked.
 */
export const FUNCTION_WORDS = new Set(
  [
    // English
    "the a an i and but or so if in on at to for of it is this that these those we you he she they there here as by with from my our your their please also just thanks thank yes no ok okay sure when what how why who where which will can could would should do does did have has are was were be been not let let's now then after before again all any some hi hello hey bye goodbye see dear best kind regards sincerely cheers greetings welcome unfortunately however finally first second also meanwhile otherwise today tomorrow yesterday",
    // Swedish
    "jag vi du ni han hon det den de en ett och men att om på för med som är var har kan ska vill tack hej hallå tjena ja nej här där när hur vad vem vilken också bara nu sedan så eller mycket kära bästa vänliga hälsningar mvh hälsning ha god goda trevlig trevliga idag imorgon igår tyvärr dock",
    // German
    "ich wir sie er es der die das ein eine und aber oder dass mit für ist war hat kann bitte danke hallo liebe lieber guten tag morgen abend sehr viele grüße gruß freundliche vielen dank ja nein hier wenn wie was wer auch nur jetzt dann im auf zu von leider heute gestern",
  ]
    .join(" ")
    .split(" "),
);

const WORD = /[\p{L}\p{M}\p{N}]+(?:['’-][\p{L}\p{M}\p{N}]+)*/gu;
const UPPER = /^\p{Lu}/u;
const HAS_DIGIT = /\p{N}/u;

const normal = (word: string): string => word.normalize("NFC").toLowerCase().replace(/’/g, "'");

type Token = { word: string; norm: string; gap: Gap; sentenceStart: boolean };
/** What lies between a token and the one before it. */
type Gap = "start" | "space" | "comma" | "break";

function tokenise(text: string): Token[] {
  const out: Token[] = [];
  let prevEnd = 0;
  for (const found of text.matchAll(WORD)) {
    const word = found[0];
    const between = text.slice(prevEnd, found.index);
    let gap: Gap = "break";
    if (out.length === 0) gap = "start";
    else if (/^[ \t]+$/.test(between)) gap = "space";
    else if (/^,[ \t]*$/.test(between)) gap = "comma";
    out.push({
      word,
      norm: normal(word),
      gap,
      sentenceStart: out.length === 0 || /[.!?\r\n]/.test(between),
    });
    prevEnd = found.index + word.length;
  }
  return out;
}

/** Text with the parts that are never names taken out: URLs, addresses and `[image:...]` markers. */
function cleaned(text: string): string {
  return text
    .replace(/\[image:[^\]\r\n]*\]/gi, " ")
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, " ")
    .replace(/mailto:\S+/gi, " ")
    .replace(/[\w.+%-]+@[\w-]+(?:\.[\w-]+)+/g, " ");
}

/** The forms a word can be covered as: itself, and without a genitive ending. */
function forms(norm: string): string[] {
  const out = [norm];
  if (/'s$/.test(norm)) out.push(norm.slice(0, -2));
  if (/s$/.test(norm)) out.push(norm.slice(0, -1));
  return out;
}

/**
 * The capitalised words of a mail's text that could be names, as written.
 * `display` is a display name: nothing is skipped there but words with
 * digits and calendar words, and an all-caps word counts.
 */
export function capitalisedWords(text: string, display = false): string[] {
  const found: string[] = [];
  let inRun = false;
  for (const token of tokenise(cleaned(text))) {
    const { word, norm } = token;
    if (HAS_DIGIT.test(word) || !UPPER.test(word) || CALENDAR_WORDS.has(norm)) {
      inRun = false;
      continue;
    }
    if (display) {
      found.push(word);
      continue;
    }
    if (word === word.toUpperCase()) continue;
    const functional = FUNCTION_WORDS.has(norm);
    if (functional && (token.sentenceStart || inRun)) {
      inRun = true;
      continue;
    }
    inRun = false;
    found.push(word);
  }
  return found;
}

/** Edit distance between two short words. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(
        (row[j] ?? 0) + 1,
        (next[j - 1] ?? 0) + 1,
        (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

const close = (a: string, b: string): boolean =>
  a !== b && distance(a, b) <= (Math.min(a.length, b.length) <= 4 ? 1 : 2);

// ---------------------------------------------------------------- arguments

export type NameArgs = { entries: NameEntry[]; notNames: string[] };

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const filled = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

/** One entry of `names`, or what is wrong with it. */
function parseEntry(each: unknown, at: number): NameEntry | string {
  const label = `names[${at}]`;
  const entry = asRecord(each);
  if (entry === null) return `${label} is not an object { name, source }`;
  const name = entry["name"];
  if (!filled(name) || tokenise(name).length === 0) return `${label} has no name`;
  const source = asRecord(entry["source"]);
  if (source === null) return `${label} (${name}) has no source`;
  const kind = source["kind"];
  const id = source["id"];
  const where = source["where"];
  if (kind === "mail" && filled(id)) return { name: name.trim(), source: { kind, id: id.trim() } };
  if (kind === "other" && filled(where)) {
    return { name: name.trim(), source: { kind, where: where.trim() } };
  }
  if (kind === "reader") return { name: name.trim(), source: { kind } };
  if (kind === "mail") return `${label} (${name}): a mail source needs the thread or message id`;
  if (kind === "other") {
    return `${label} (${name}): an "other" source needs \`where\`, saying exactly which record, event, profile or page`;
  }
  return `${label} (${name}): source.kind must be "mail", "other" or "reader"`;
}

/** Reads `names` and `not_names`, or says every way they are malformed. */
export function parseNameArgs(args: Args): NameArgs | string {
  const problems: string[] = [];
  const entries: NameEntry[] = [];
  const given = args["names"];
  if (!Array.isArray(given)) {
    problems.push(
      "`names` is required: an array of { name, source }, [] when the mail has no names",
    );
  } else {
    given.forEach((each, at) => {
      const parsed = parseEntry(each, at);
      if (typeof parsed === "string") problems.push(parsed);
      else entries.push(parsed);
    });
  }
  const notGiven = args["not_names"] ?? [];
  const valid = Array.isArray(notGiven) && notGiven.every((each) => typeof each === "string");
  if (!valid) problems.push("`not_names` must be an array of strings");
  if (problems.length > 0) return `Not done: ${problems.join("; ")}.`;
  return { entries, notNames: notGiven as string[] };
}

// ----------------------------------------------------------------- evidence

/** What a source holds: texts to read names from, each tokenised on its own. */
export type Evidence = Token[][];

const textsOf = (texts: string[]): Evidence => texts.map((each) => tokenise(each));

const displayNames = (value: string): string[] =>
  parseAddresses(value)
    .map((box) => decodeEncodedWords(box.name))
    .filter((each) => each !== "");

/** Text parts of a payload that are not attachments, plain and HTML apart. */
function textParts(part: Part, into: { plain: string[]; html: string[] }): void {
  if (part.filename === "" && part.body.data !== "") {
    const data = Buffer.from(part.body.data, "base64url").toString("utf8");
    if (part.mimeType === "text/plain") into.plain.push(data);
    else if (part.mimeType === "text/html") into.html.push(data);
  }
  for (const sub of part.parts) textParts(sub, into);
}

const QUOTE_START: RegExp[] = [
  /^-{2,}\s*(original message|ursprungligt meddelande|ursprüngliche nachricht|forwarded message|vidarebefordrat meddelande|weitergeleitete nachricht)/i,
  /^_{8,}\s*$/,
];
const QUOTE_ATTRIBUTION = /^(on|den|am)\s[\s\S]*\b(wrote|skrev|schrieb)\b[^\n]*:\s*$/i;
const HEADER_BLOCK = /^(from|från|von):\s/i;
const HEADER_NEXT = /^(sent|skickat|gesendet|date|datum):/i;

/** What a sender wrote themselves: the text without quoted lines and everything after "On … wrote:". */
export function ownText(text: string): string {
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? "";
    const next = `${line} ${lines[at + 1] ?? ""}`;
    if (
      QUOTE_START.some((each) => each.test(line.trim())) ||
      (/^(on|den|am)\s/i.test(line.trim()) &&
        (QUOTE_ATTRIBUTION.test(line.trim()) || QUOTE_ATTRIBUTION.test(next.trim()))) ||
      (HEADER_BLOCK.test(line.trim()) &&
        lines.slice(at + 1, at + 4).some((each) => HEADER_NEXT.test(each.trim())))
    ) {
      break;
    }
    if (!line.trimStart().startsWith(">")) kept.push(line);
  }
  return kept.join("\n");
}

function withoutBlockquotes(html: string): string {
  const innermost = /<blockquote\b(?:(?!<blockquote\b)[\s\S])*?<\/blockquote>/gi;
  let current = html;
  for (let guard = 0; guard < 50; guard++) {
    const next = current.replace(innermost, "");
    if (next === current) break;
    current = next;
  }
  return current;
}

/** The body a sender wrote in a message: plain text if present, else the HTML as text; no quoted history. */
export function ownBody(payload: Part): string {
  const found = { plain: [] as string[], html: [] as string[] };
  textParts(payload, found);
  const text =
    found.plain.length > 0
      ? found.plain.join("\n")
      : htmlToText(withoutBlockquotes(found.html.join("\n")));
  return ownText(text);
}

/** Whether the reader wrote the message, or it is a draft of theirs. */
const byReader = (message: GmailMessage, self: string): boolean =>
  message.labelIds.includes("SENT") ||
  message.labelIds.includes("DRAFT") ||
  parseAddresses(headerValue(message.payload.headers, "From")).some(
    (box) => box.address.toLowerCase() === self.toLowerCase(),
  );

/**
 * The names a message may be a source for: the display name of any From
 * header; and, for a message the reader did not write, its To and Cc display
 * names and the body its sender wrote. Never the body, subject or recipients
 * of the reader's own mail or a draft.
 */
export function messageEvidence(message: GmailMessage, self: string): string[] {
  const header = (name: string) => headerValue(message.payload.headers, name);
  const texts = displayNames(header("From"));
  if (byReader(message, self)) return texts;
  return [
    ...texts,
    ...displayNames(header("To")),
    ...displayNames(header("Cc")),
    ownBody(message.payload),
  ];
}

/** The From display names of a whole thread: what a reply or forward has as evidence unasked. */
export function threadSenders(thread: GmailThread): string[] {
  return thread.messages.flatMap((each) => displayNames(headerValue(each.payload.headers, "From")));
}

// ----------------------------------------------------------------- matching

/** Whether the words of `name` occur in a text as adjacent words, or as "Surname, First". */
function occurs(name: Token[], text: Token[]): boolean {
  const n = name.length;
  for (let at = 0; at + n <= text.length; at++) {
    const forward = name.every(
      (word, i) => text[at + i]?.norm === word.norm && (i === 0 || text[at + i]?.gap === "space"),
    );
    if (forward) return true;
  }
  if (n < 2) return false;
  const last = name[n - 1] as Token;
  for (let at = 0; at + n <= text.length; at++) {
    if (text[at]?.norm !== last.norm) continue;
    const rest = name.slice(0, n - 1);
    const rotated = rest.every(
      (word, i) =>
        text[at + 1 + i]?.norm === word.norm &&
        text[at + 1 + i]?.gap === (i === 0 ? "comma" : "space"),
    );
    if (rotated) return true;
  }
  return false;
}

/** Why a name is not in a source: what was looked for, and any close spelling there. */
function mismatch(entry: NameEntry, label: string, evidence: Evidence): string {
  const looked = tokenise(entry.name);
  const all = evidence.flat();
  const candidates = new Set<string>();
  for (const word of looked) {
    for (const token of all) {
      if (UPPER.test(token.word) && close(word.norm, token.norm)) candidates.add(token.word);
    }
  }
  const have = looked.every((word) => all.some((token) => token.norm === word.norm));
  const base = have
    ? `"${entry.name}" is not written as one name (adjacent words, or "Surname, First") in ${label}`
    : `"${entry.name}" is not in ${label}`;
  return candidates.size === 0
    ? `${base}`
    : `${base}; a close spelling there is ${[...candidates]
        .slice(0, 3)
        .map((each) => `"${each}"`)
        .join(", ")} (a candidate to check, not to adopt unchecked)`;
}

// -------------------------------------------------------------------- check

/** What the session wrote of a mail, to be scanned for names. */
export type MailText = {
  /** The subject, only when the session wrote it. */
  subject?: string;
  body: string;
  /** The `html` argument, when given. */
  html?: string;
  /** To, Cc and Bcc address lists the session passed. */
  people: string[];
};

/** A mail source's evidence, or why it could not be read. */
async function fetchSource(
  client: GmailClient,
  id: string,
  self: string,
): Promise<Evidence | string> {
  const thread = await client.thread(id);
  if (thread.ok && thread.value.messages.length > 0) {
    return textsOf(thread.value.messages.flatMap((each) => messageEvidence(each, self)));
  }
  const message = await client.message(id);
  if (message.ok) return textsOf(messageEvidence(message.value, self));
  return thread.ok ? "it holds no messages" : (failureText(thread).split("\n")[0] ?? "");
}

/** What a mail's words are: the prose to scan, the display names, and every word in them as a set. */
function mailWordsOf(mail: MailText): { prose: string[]; people: string[]; present: Set<string> } {
  const prose = [mail.subject ?? "", mail.body, htmlToText(mail.html ?? "")].filter(
    (each) => each.trim() !== "",
  );
  const people = mail.people.flatMap(displayNames);
  const present = new Set(
    [...prose, ...people].flatMap((text) =>
      tokenise(cleaned(text)).flatMap((token) => forms(token.norm)),
    ),
  );
  return { prose, people, present };
}

/** The problems of the entries whose names the mail uses: unreadable or mismatching mail sources. */
async function verify(
  client: GmailClient,
  self: string,
  entries: NameEntry[],
  present: Set<string>,
): Promise<string[]> {
  const problems: string[] = [];
  const fetched = new Map<string, Promise<Evidence | string>>();
  for (const entry of entries) {
    const looked = tokenise(entry.name);
    // A listed name that appears nowhere in the mail is harmless.
    if (entry.source.kind !== "mail" || !looked.some((word) => present.has(word.norm))) continue;
    const id = entry.source.id;
    const pending = fetched.get(id) ?? fetchSource(client, id, self);
    fetched.set(id, pending);
    const evidence = await pending;
    if (typeof evidence === "string") {
      problems.push(
        `the mail source ${id} for "${entry.name}" could not be read (${evidence}), so the name is not verified`,
      );
    } else if (!evidence.some((text) => occurs(looked, text))) {
      problems.push(mismatch(entry, `mail ${id}`, evidence));
    }
  }
  return problems;
}

/** The capitalised words nothing covers, as one problem; null when all are covered. */
function uncoveredProblem(
  words: { prose: string[]; people: string[] },
  covered: Set<string>,
): string | null {
  const found = new Map<string, string>();
  for (const text of words.prose) {
    for (const word of capitalisedWords(text)) found.set(normal(word), word);
  }
  for (const text of words.people) {
    for (const word of capitalisedWords(text, true)) found.set(normal(word), word);
  }
  const uncovered = [...found.entries()].filter(
    ([norm]) => !forms(norm).some((form) => covered.has(form)),
  );
  if (uncovered.length === 0) return null;
  const listed = [...covered];
  const lines = uncovered.map(([norm, word]) => {
    const near = listed.find((each) => close(norm, each));
    return near === undefined
      ? `"${word}"`
      : `"${word}" (close to "${near}" in names or not_names: is the spelling right?)`;
  });
  return `these capitalised words have no source: ${lines.join(", ")}. Give each person's name a written source in \`names\` (not dictation), or put the word in \`not_names\` if it is not a person's name`;
}

/**
 * Checks every first name and surname of a mail. Null when the mail may be
 * shown; else the "Not done: ..." text listing every problem at once.
 * `thread` is the thread a reply or forward answers: its From display names
 * count as evidence without an entry in `names`.
 */
export async function checkMailNames(
  client: GmailClient,
  self: string,
  args: Args,
  mail: MailText,
  thread?: GmailThread,
): Promise<string | null> {
  const parsed = parseNameArgs(args);
  if (typeof parsed === "string") return parsed;
  const words = mailWordsOf(mail);
  const covered = new Set<string>();
  const given = [
    ...parsed.notNames,
    ...parsed.entries.map((each) => each.name),
    ...(thread === undefined ? [] : threadSenders(thread)),
  ];
  for (const text of given) for (const token of tokenise(text)) covered.add(token.norm);

  const problems = await verify(client, self, parsed.entries, words.present);
  const uncovered = uncoveredProblem(words, covered);
  if (uncovered !== null) problems.push(uncovered);
  if (problems.length === 0) return null;
  return `Not done: ${problems.join("; ")}. Nothing was shown to the reader. Fix everything above and call again.`;
}
