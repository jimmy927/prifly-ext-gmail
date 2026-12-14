/**
 * Whose move a mail is: the colour and the one line the board shows on it.
 *
 * Facts about the mail's sessions come first and show at once; what the model
 * said about the rest (`judge.ts`) fills in later. Everything here is a pure
 * function of what it is given, so the clock is an argument.
 */

import { createHash } from "node:crypto";
import type { DecorationTone, ExtensionApi, ExtensionSession } from "@prifly/extension-api";
import type { LaunchStatus } from "./launch-status";
import type { MailFace } from "./mail-face";
import { type MailState, mailKey, sessionsOf } from "./mail-state";

/** Whose move, as the model says it. */
export type Move = "reader" | "other" | "working" | "done" | "none";

export const MOVES: readonly Move[] = ["reader", "other", "working", "done", "none"];

/** The model's answer for one mail, with the key of the facts it was given. */
export type Judged = {
  key: string;
  move: Move;
  line: string;
  /**
   * What the thread was when it was asked about (`mailSeenKey`): while the
   * thread is the same, the line stays on the mail after its facts changed, until
   * the new answer comes. Absent in an answer kept by an older version.
   */
  seen?: string;
};

/** A line on the board is one line, at most this long. */
export const LINE_MAX = 80;

const TONES: Record<Exclude<Move, "none">, DecorationTone> = {
  reader: "critical",
  other: "warning",
  working: "info",
  done: "good",
};

/** One trimmed line of at most `max` characters; "" for anything that is not text or is blank. */
export function oneLine(text: unknown, max: number = LINE_MAX): string {
  if (typeof text !== "string") return "";
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`;
}

/** The status of a move; none for "none" and for a move with no words. */
export function statusOfMove(move: Move, line: unknown): LaunchStatus | null {
  if (move === "none") return null;
  const text = oneLine(line);
  return text === "" ? null : { tone: TONES[move], text };
}

const STOCKHOLM = "Europe/Stockholm";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The day, month and year of an instant on a Stockholm wall clock. */
function stockholm(at: number): { year: string; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: STOCKHOLM,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(at));
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return { year: part("year"), month: Number(part("month")), day: Number(part("day")) };
}

/** "2026-12-17": the local day in Stockholm, which is what "today" means to the reader. */
export function stockholmDay(at: number): string {
  const { year, month, day } = stockholm(at);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** "17 Dec", the Stockholm date of an instant. */
export function stockholmDate(at: number): string {
  const { month, day } = stockholm(at);
  return `${day} ${MONTHS[month - 1] ?? ""}`;
}

/** Whether prifly's tray would call the session busy. */
export function isWorking(state: string): boolean {
  return state === "starting" || state === "working" || state === "agents";
}

/** " (1a2b3c4d)" or " (commit 1a2b3c4d)": 7 to 40 hex characters with a digit among them. */
const COMMIT_HASH =
  /\s*\((?:(?:commit|sha|hash|revision|rev|at|in|on)\s+)?`?(?=[0-9a-f]*\d)[0-9a-f]{7,40}`?\)/gi;

/** A line of a session's own brief without its commit hashes, which say nothing on a board. */
const briefLine = (item: unknown): string =>
  oneLine(typeof item === "string" ? item.replace(COMMIT_HASH, "") : item);

/** Whether prifly says what a session's brief holds, whether it asks and when it is snoozed. */
export const hasSessionFacts = (api: ExtensionApi): boolean =>
  api.features?.includes("session-facts") === true;

/**
 * What needs no model: a session working on the mail now, not one that was
 * put away. A mail with one of these is never asked about.
 */
export function settledStatus(sessions: readonly ExtensionSession[]): LaunchStatus | null {
  if (sessions.some((session) => session.archived !== true && isWorking(session.state))) {
    return { tone: "info", text: "Being worked on" };
  }
  return null;
}

/** The first line of what is blocked: on the reader first, then on anybody else. */
function blockedStatus(live: readonly ExtensionSession[]): LaunchStatus | null {
  for (const [list, tone] of [
    ["blockedOnYou", "critical"],
    ["blocked", "warning"],
  ] as const) {
    for (const session of live) {
      const line = (session.brief?.[list] ?? []).map(briefLine).find((text) => text !== "");
      if (line !== undefined) return { tone, text: line };
    }
  }
  return null;
}

/** A snooze that has not ended, as the date it ends. */
function snoozedStatus(live: readonly ExtensionSession[], now: number): LaunchStatus | null {
  for (const session of live) {
    const until = Date.parse(session.snoozedUntil ?? "");
    if (!Number.isNaN(until) && until > now) {
      return { tone: "warning", text: `Snoozed until ${stockholmDate(until)}` };
    }
  }
  return null;
}

/**
 * The fallback, from the sessions that are not archived: what is blocked on
 * the reader, what is blocked, a snooze that has not ended, a question asked.
 */
export function briefStatus(
  sessions: readonly ExtensionSession[],
  now: number,
): LaunchStatus | null {
  const live = sessions.filter((session) => session.archived !== true);
  const asked = live.some((session) => session.asksYou === true);
  return (
    blockedStatus(live) ??
    snoozedStatus(live, now) ??
    (asked ? { tone: "critical", text: "Waiting for you" } : null)
  );
}

/** What one session says to the model, and what its facts are for the key. asksYou is left out on purpose. */
export type AskSession = {
  title: string;
  state: string;
  snoozedUntil: string | null;
  archived: boolean;
  done: string[];
  next: string[];
  blocked: string[];
  blockedOnYou: string[];
};

export function askSession(session: ExtensionSession): AskSession {
  const brief = session.brief;
  return {
    title: session.title,
    state: session.state,
    snoozedUntil: session.snoozedUntil ?? null,
    archived: session.archived === true,
    done: (brief?.done ?? []).slice(-8),
    next: brief?.next ?? [],
    blocked: brief?.blocked ?? [],
    blockedOnYou: brief?.blockedOnYou ?? [],
  };
}

/**
 * The sessions linked to this mail, by session id so that their order never
 * changes a key. Where prifly does not say what a session's brief holds, only
 * the facts it always has.
 */
export function linkedFor(api: ExtensionApi, state: MailState, key: string): ExtensionSession[] {
  const facts = hasSessionFacts(api);
  return sessionsOf(api, state, key)
    .sort((one, other) => (one.id < other.id ? -1 : one.id > other.id ? 1 : 0))
    .map((session) =>
      facts
        ? session
        : { id: session.id, title: session.title, cwd: session.cwd, state: session.state },
    );
}

/**
 * The facts the model is judged on, as the key sees them: the thread's last
 * message and how many there are, never its labels, so that starring or reading
 * a mail asks nothing new. The day counts only for a mail with a session, whose
 * answer ages (a snooze ends, a wait grows long).
 */
export function mailJudgeKey(
  account: string,
  face: MailFace,
  sessions: readonly ExtensionSession[],
  now: number,
): string {
  const text = JSON.stringify([
    account.toLowerCase(),
    face.thread,
    face.last,
    face.messages,
    face.subject,
    sessions.map(askSession),
    sessions.length > 0 ? stockholmDay(now) : null,
  ]);
  return createHash("sha1").update(text).digest("hex").slice(0, 20);
}

/** The thread as it stands: its last message, how many there are, its subject. Nothing of the sessions. */
export function mailSeenKey(face: MailFace): string {
  const text = JSON.stringify([face.thread, face.last, face.messages, face.subject]);
  return createHash("sha1").update(text).digest("hex").slice(0, 20);
}

/** A mail on the board and the sessions linked to it, as the status needs them. */
export type MailContext = { key: string; face: MailFace; sessions: ExtensionSession[] };

export function contextOf(
  api: ExtensionApi,
  state: MailState,
  account: string,
  face: MailFace,
): MailContext {
  const key = mailKey(account, face.thread);
  return { key, face, sessions: linkedFor(api, state, key) };
}

/**
 * Whose move a mail is, or null when nothing says. In order: a session
 * working on it, the model's answer for exactly these facts, and then what
 * the sessions themselves say. Last, while the thread is unchanged, the line
 * of an answer given for other facts (a session was linked since, say): it
 * stays until the new answer comes, and never wins over the rest.
 */
export function statusOf(
  account: string,
  context: MailContext,
  stored: Judged | undefined,
  now: number,
): LaunchStatus | null {
  const settled = settledStatus(context.sessions);
  if (settled !== null) return settled;
  const current =
    stored !== undefined &&
    stored.key === mailJudgeKey(account, context.face, context.sessions, now);
  if (current) {
    const judged = statusOfMove(stored.move, stored.line);
    if (judged !== null) return judged;
  }
  const said = briefStatus(context.sessions, now);
  if (said !== null || current || stored === undefined) return said;
  return stored.seen === mailSeenKey(context.face) ? statusOfMove(stored.move, stored.line) : null;
}
