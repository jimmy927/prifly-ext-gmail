/**
 * The name check for a proposed mail. Sessions are dictated to, so names in
 * them are often misspelled; every first name and surname in a mail needs a
 * written source that is not dictation, or the mail never reaches the
 * reader's card.
 *
 * Pure parts: the evidence a message gives, matching a name against it, and
 * finding the capitalised words and full names a mail leaves uncovered. `checkMailNames` fetches the mail sources
 * and answers the problems in one text, or null when the mail may be shown.
 */

import { failureText, type GmailClient } from "./gmail";
import type { GmailMessage, GmailThread, Part } from "./gmail-types";
import { decodeEncodedWords, headerValue, htmlToText, parseAddresses } from "./mime";
import { type NameEntry, parseNameArgs } from "./name-args";
import {
  capitalisedRuns,
  capitalisedWords,
  cleaned,
  close,
  forms,
  normal,
  type Token,
  tokenise,
  UPPER,
} from "./name-words";
import type { Args } from "./tool-kit";

// ----------------------------------------------------------------- evidence

/** What a source holds: texts to read names from, each tokenised on its own. */
export type Evidence = Token[][];

const textsOf = (texts: string[]): Evidence => texts.map((each) => tokenise(each));

const displayNames = (value: string): string[] =>
  parseAddresses(value)
    .map((box) => decodeEncodedWords(box.name))
    .filter((each) => each !== "");

/**
 * Text as evidence: addresses, links and bare domains with paths ("example.com/goran")
 * are never a written name, so they go before the words are read. `cleaned` only
 * handles what starts with a scheme or `www.`, and is left as it is for the scan.
 */
const prose = (text: string): string =>
  cleaned(
    text
      .replace(/\b(?:https?:\/\/|www\.)\S+/gi, " | ")
      .replace(/[^\s<>()[\],;]*@[^\s<>()[\],;]+/g, " | ")
      .replace(
        /[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*\.[a-z]{2,}(?![\p{L}\p{N}])(?::\d+)?(?:[/?#]\S*)?/gu,
        " | ",
      ),
  );

/** Display names as evidence: one that is only an address is none. */
const evidenceNames = (value: string): string[] =>
  displayNames(value)
    .map(prose)
    .filter((each) => each.trim() !== "");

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
  const texts = evidenceNames(header("From"));
  if (byReader(message, self)) return texts;
  return [
    ...texts,
    ...evidenceNames(header("To")),
    ...evidenceNames(header("Cc")),
    prose(ownBody(message.payload)),
  ];
}

/** The From display names of a whole thread: what a reply or forward has as evidence unasked. */
export function threadSenders(thread: GmailThread): string[] {
  return thread.messages.flatMap((each) =>
    evidenceNames(headerValue(each.payload.headers, "From")),
  );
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
 * The full names a mail writes whose words are each known but never together:
 * each run of two or more adjacent capitalised words must occur whole (or as
 * "Surname, First", the last word possibly in the genitive) inside one
 * covering text, a `names` entry or a From display name of the thread.
 */
function recombinedNames(
  words: { prose: string[]; people: string[] },
  stop: Set<string>,
  covered: Set<string>,
  texts: string[],
): string | null {
  const known = texts.map(tokenise);
  const found = new Map<string, string>();
  const runs = [
    ...words.prose.flatMap((text) => capitalisedRuns(text, false, stop)),
    ...words.people.flatMap((text) => capitalisedRuns(text, true, stop)),
  ];
  for (const run of runs) {
    if (!run.every((token) => forms(token.norm).some((form) => covered.has(form)))) continue;
    const last = run[run.length - 1] as Token;
    const together = forms(last.norm).some((form) =>
      known.some((text) => occurs([...run.slice(0, -1), { ...last, norm: form }], text)),
    );
    if (!together)
      found.set(run.map((token) => token.norm).join(" "), run.map((t) => t.word).join(" "));
  }
  if (found.size === 0) return null;
  const listed = [...found.values()].map((each) => `"${each}"`).join(", ");
  return `these full names are made of words that are each known but not together as one name in any single source: ${listed}. Give each full name a written source of its own in \`names\``;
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
  const senders = thread === undefined ? [] : threadSenders(thread);
  const given = [...parsed.notNames, ...parsed.entries.map((each) => each.name), ...senders];
  for (const text of given) for (const token of tokenise(text)) covered.add(token.norm);
  const stop = new Set(parsed.notNames.flatMap((each) => tokenise(each).map((t) => t.norm)));

  const problems = await verify(client, self, parsed.entries, words.present);
  const uncovered = uncoveredProblem(words, covered);
  if (uncovered !== null) problems.push(uncovered);
  const together = [...parsed.entries.map((each) => each.name), ...senders];
  const recombined = recombinedNames(words, stop, covered, together);
  if (recombined !== null) problems.push(recombined);
  if (problems.length === 0) return null;
  return `Not done: ${problems.join("; ")}. Nothing was shown to the reader. Fix everything above and call again.`;
}
