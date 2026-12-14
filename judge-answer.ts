/** What the model's answer and the kept answers are checked to be. */

import { type Judged, MOVES, type Move, oneLine } from "./mail-status";

/** The kept answers, as a stored document holds them; whatever is not an answer is dropped. */
export function parseJudgements(value: unknown): Map<string, Judged> {
  const kept = new Map<string, Judged>();
  const answers = (value as { answers?: unknown } | null | undefined)?.answers;
  if (typeof answers !== "object" || answers === null) return kept;
  for (const [mail, raw] of Object.entries(answers)) {
    const entry = raw as Partial<Judged> | null;
    if (typeof entry !== "object" || entry === null) continue;
    const { key, move, line } = entry;
    if (typeof key !== "string" || typeof line !== "string") continue;
    if (!MOVES.includes(move as Move)) continue;
    const { seen } = entry;
    kept.set(mail, {
      key,
      move: move as Move,
      line,
      ...(typeof seen === "string" ? { seen } : {}),
    });
  }
  return kept;
}

type Said = Omit<Judged, "key">;

/** One row of the answer: null when it is not a row at all, undefined when it is one to skip. */
function rowOf(raw: unknown): [string, Said] | null | undefined {
  if (typeof raw !== "object" || raw === null) return null;
  const { mail, move, line } = raw as Record<string, unknown>;
  if (typeof mail !== "string" || typeof move !== "string" || typeof line !== "string") return null;
  if (!MOVES.includes(move as Move)) return undefined;
  const words = oneLine(line);
  return [
    mail,
    move === "none" || words === ""
      ? { move: "none", line: "" }
      : { move: move as Move, line: words },
  ];
}

/**
 * The answer, checked: null when it is not JSON or not the shape asked for.
 * A mail it does not know is ignored, a move it does not know is dropped, a
 * move with no words is none, the first answer for a mail wins.
 */
export function parseAnswer(text: string, asked: ReadonlySet<string>): Map<string, Said> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const mails = (parsed as { mails?: unknown } | null)?.mails;
  if (!Array.isArray(mails)) return null;
  const answers = new Map<string, Said>();
  for (const raw of mails) {
    const row = rowOf(raw);
    if (row === null) return null;
    if (row !== undefined && asked.has(row[0]) && !answers.has(row[0])) answers.set(row[0], row[1]);
  }
  return answers;
}
