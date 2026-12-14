/**
 * The mails a judge run asks about: the ones due, their threads read a few at
 * a time, and the one ask of the model. Nothing here logs: it is mail text.
 */

import type { LlmAnswer } from "@prifly/extension-api";
import type { Ask } from "./ask-queue";
import type { GmailClient } from "./gmail";
import { parseAnswer } from "./judge-answer";
import { type AskMail, type AskMessage, judgeInput, SCHEMA, SYSTEM } from "./judge-prompt";
import type { MailFace } from "./mail-face";
import {
  askSession,
  contextOf,
  type Judged,
  type MailContext,
  mailJudgeKey,
  mailSeenKey,
  settledStatus,
  statusOf,
} from "./mail-status";
import { readThreadText } from "./mail-text";
import type { MailWorld } from "./mail-world";

export const MOST_MAILS = 40;
/** How many threads are read at once. */
const READ_AT_ONCE = 5;

/** A mail of the board that has no answer yet for the facts it stands on now. */
export type Due = { context: MailContext; key: string };
export type Read = Due & { messages: AskMessage[] };

/** A reason for a run's end: logged, and what decides how long to wait. */
export type Outcome =
  | "ok"
  | "nothing"
  | "no-model"
  | "not-allowed"
  | "capped"
  | "failed"
  | "bad-answer"
  | "threw"
  | "threads-failed";

/** The mails on the board once each, whichever column holds them. */
export function boardFaces(world: MailWorld): MailFace[] {
  const { unread, starred } = world.columns();
  const seen = new Set<string>();
  return [...starred, ...unread].filter((face) => {
    if (seen.has(face.thread)) return false;
    seen.add(face.thread);
    return true;
  });
}

export const accountOf = (world: MailWorld): string | null => world.connection()?.account ?? null;

/** The mails with no answer yet for these facts, a mail with a session at work left out. */
export function dueMails(world: MailWorld, memory: ReadonlyMap<string, Judged>, t: number): Due[] {
  const account = accountOf(world);
  if (account === null) return [];
  return boardFaces(world).flatMap((face) => {
    const context = contextOf(world.api, world.state, account, face);
    if (settledStatus(context.sessions) !== null) return [];
    const key = mailJudgeKey(account, face, context.sessions, t);
    return memory.get(context.key)?.key === key ? [] : [{ context, key }];
  });
}

/** What each mail on the board says now, to see whether an answer changed any of it. */
export function boardStatuses(
  world: MailWorld,
  memory: ReadonlyMap<string, Judged>,
  t: number,
): Map<string, string> {
  const account = accountOf(world) ?? "";
  return new Map(
    boardFaces(world).map((face) => {
      const context = contextOf(world.api, world.state, account, face);
      const status = statusOf(account, context, memory.get(context.key), t);
      return [context.key, status === null ? "" : `${status.tone}|${status.text}`];
    }),
  );
}

/**
 * The newest messages of up to `MOST_MAILS` due mails, their threads read a few
 * at a time. A thread Gmail will not give is skipped; when a whole few fail
 * together, Gmail is not answering and the rest are not tried.
 */
export async function readSome(
  client: GmailClient | null,
  open: readonly Due[],
): Promise<{ read: Read[]; skipped: number }> {
  const read: Read[] = [];
  let at = 0;
  // Mails whose text is not to be had: left out of this run, and still due.
  let skipped = client === null ? open.length : 0;
  while (client !== null && at < open.length && read.length < MOST_MAILS) {
    const chunk = open.slice(at, at + Math.min(READ_AT_ONCE, MOST_MAILS - read.length));
    at += chunk.length;
    const texts = await Promise.all(
      chunk.map((due) => readThreadText(client, due.context.face.thread).catch(() => null)),
    );
    const got = chunk.flatMap((due, index) => {
      const messages = texts[index];
      return messages === null || messages === undefined ? [] : [{ ...due, messages }];
    });
    read.push(...got);
    skipped += chunk.length - got.length;
    if (got.length === 0) {
      skipped += open.length - at;
      break;
    }
  }
  return { read, skipped };
}

const toAsk = (read: readonly Read[]): AskMail[] =>
  read.map(({ context, messages }) => ({
    mail: context.face.thread,
    subject: context.face.subject,
    from: context.face.from,
    starred: context.face.starred,
    messages,
    sessions: context.sessions.map(askSession),
  }));

/** What one ask came to: how it ended, and the answers it gave, each with the key of the facts. */
export async function askModel(
  ask: Ask,
  today: string,
  read: readonly Read[],
): Promise<{ outcome: Outcome; answered: Map<string, Judged> }> {
  const answered = new Map<string, Judged>();
  let answer: LlmAnswer;
  try {
    answer = await ask({
      tier: "balanced",
      system: SYSTEM,
      schema: SCHEMA,
      prompt: judgeInput(today, toAsk(read)),
    });
  } catch {
    return { outcome: "threw", answered };
  }
  if (!answer.ok) return { outcome: answer.code, answered };
  const parsed = parseAnswer(answer.text, new Set(read.map(({ context }) => context.face.thread)));
  if (parsed === null) return { outcome: "bad-answer", answered };
  for (const { context, key } of read) {
    const said = parsed.get(context.face.thread) ?? { move: "none" as const, line: "" };
    answered.set(context.key, { key, ...said, seen: mailSeenKey(context.face) });
  }
  return { outcome: "ok", answered };
}
