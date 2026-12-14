/**
 * Words of a mail for the name check: tokens with what lies between them, the
 * capitalised words and runs of them that could be names, the function words
 * skipped at a sentence start, and close spellings.
 */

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

/** Greetings and sign-offs: after one at a sentence start, the words that go with it are skipped too ("Guten Morgen"). */
const RUN_WORDS = new Set(
  "hi hello hey dear best kind regards sincerely cheers greetings bye goodbye hej hallå tjena kära bästa vänliga hälsningar hälsning mvh med tack goda trevlig hallo liebe lieber guten tag morgen abend sehr viele grüße gruß freundliche vielen dank mit".split(
    " ",
  ),
);

/** I'm, I'll, I've and I'd: never names, wherever they stand. */
const FIRST_PERSON = /^i'(m|ll|ve|d)$/;

/** A function word, alone or with a contraction ending (it's, we're, don't, can't). */
const functional = (norm: string): boolean =>
  FUNCTION_WORDS.has(norm) ||
  /n't$/.test(norm) ||
  FUNCTION_WORDS.has(norm.replace(/'(s|re|ll|ve|d)$/, ""));

const WORD = /[\p{L}\p{M}\p{N}]+(?:['’-][\p{L}\p{M}\p{N}]+)*/gu;
export const UPPER = /^\p{Lu}/u;
const HAS_DIGIT = /\p{N}/u;

export const normal = (word: string): string =>
  word.normalize("NFC").toLowerCase().replace(/’/g, "'");

export type Token = { word: string; norm: string; gap: Gap; sentenceStart: boolean };
/** What lies between a token and the one before it. */
type Gap = "start" | "space" | "comma" | "break";

export function tokenise(text: string): Token[] {
  const out: Token[] = [];
  let prevEnd = 0;
  for (const found of text.matchAll(WORD)) {
    const word = found[0];
    const between = text.slice(prevEnd, found.index);
    let gap: Gap = "break";
    if (out.length === 0) gap = "start";
    else if (/^[ \t\u00a0]+$/.test(between)) gap = "space";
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
export function cleaned(text: string): string {
  return text
    .replace(/\[image:[^\]\r\n]*\]/gi, " ")
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, " ")
    .replace(/mailto:\S+/gi, " ")
    .replace(/[\w.+%-]+@[\w-]+(?:\.[\w-]+)+/g, " ");
}

/** The forms a word can be covered as: itself, and without a genitive ending. */
export function forms(norm: string): string[] {
  const out = [norm];
  if (/'s$/.test(norm)) out.push(norm.slice(0, -2));
  if (/s$/.test(norm)) out.push(norm.slice(0, -1));
  return out;
}

/**
 * The tokens of a text that could be names, in order, with null where a word
 * was skipped (not capitalised, a calendar word, an acronym, a function word
 * at a sentence start) so a run of names is broken there. `display` is a
 * display name: nothing is skipped there but words with digits, calendar
 * words and lowercase words, and an all-caps word counts.
 */
function scanWords(text: string, display: boolean): (Token | null)[] {
  const found: (Token | null)[] = [];
  let inRun = false;
  for (const token of tokenise(cleaned(text))) {
    const { word, norm } = token;
    if (HAS_DIGIT.test(word) || !UPPER.test(word) || CALENDAR_WORDS.has(norm)) {
      inRun = false;
      found.push(null);
    } else if (display) found.push(token);
    else if (word === word.toUpperCase() || FIRST_PERSON.test(norm)) found.push(null);
    else if ((token.sentenceStart && functional(norm)) || (inRun && RUN_WORDS.has(norm))) {
      inRun = true;
      found.push(null);
    } else {
      inRun = false;
      found.push(token);
    }
  }
  return found;
}

/** The capitalised words of a mail's text that could be names, as written. */
export function capitalisedWords(text: string, display = false): string[] {
  return scanWords(text, display).flatMap((each) => (each === null ? [] : [each.word]));
}

/**
 * The runs of two or more adjacent capitalised words (separated by spaces
 * only) in a text: what could be a full name. Skipped words and any word in
 * `stop` (the `not_names` words, as normalised forms) end a run.
 */
export function capitalisedRuns(text: string, display: boolean, stop: Set<string>): Token[][] {
  const runs: Token[][] = [];
  let run: Token[] = [];
  const end = () => {
    if (run.length >= 2) runs.push(run);
    run = [];
  };
  for (const token of scanWords(text, display)) {
    if (token === null || forms(token.norm).some((form) => stop.has(form))) end();
    else {
      if (token.gap !== "space") end();
      run.push(token);
    }
  }
  end();
  return runs;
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

export const close = (a: string, b: string): boolean =>
  a !== b && distance(a, b) <= (Math.min(a.length, b.length) <= 4 ? 1 : 2);
