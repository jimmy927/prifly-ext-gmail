/** Whose move a mail is: the order of the rules, and what the key of the facts is made of. */

import { expect, test } from "bun:test";
import type { ExtensionSession } from "@prifly/extension-api";
import { parseFace } from "../mail-face";
import {
  briefStatus,
  type Judged,
  mailJudgeKey,
  oneLine,
  settledStatus,
  statusOf,
  statusOfMove,
  stockholmDate,
  stockholmDay,
} from "../mail-status";
import { START } from "./status-world";

const NOW = START;
const ACCOUNT = "jimmy@example.com";

const session = (extra: Partial<ExtensionSession> = {}): ExtensionSession => ({
  id: "sess-one",
  title: "Plan Tuesday",
  cwd: "/",
  state: "idle",
  ...extra,
});

const face = (extra: Record<string, unknown> = {}) =>
  parseFace("t1", {
    historyId: "5",
    messages: [
      {
        id: "m1",
        labelIds: ["INBOX", "UNREAD"],
        internalDate: "1000",
        payload: {
          headers: [
            { name: "Subject", value: "Plans" },
            { name: "From", value: "Ada <a@x.se>" },
          ],
        },
      },
      ...((extra["more"] as unknown[] | undefined) ?? []),
    ],
  });

const key = (sessions: ExtensionSession[], now = NOW, mail = face()) =>
  mailJudgeKey(ACCOUNT, mail, sessions, now);

const judged = (sessions: ExtensionSession[], move: Judged["move"], line: string): Judged => ({
  key: key(sessions),
  move,
  line,
});

const context = (sessions: ExtensionSession[]) => ({
  key: `${ACCOUNT}/t1`,
  face: face(),
  sessions,
});

test("a move is a colour and a line: reader red, other amber, working blue, done green, none nothing", () => {
  expect(statusOfMove("reader", "Reply to Anna")).toEqual({
    tone: "critical",
    text: "Reply to Anna",
  });
  expect(statusOfMove("other", "Waiting for Anna")).toEqual({
    tone: "warning",
    text: "Waiting for Anna",
  });
  expect(statusOfMove("working", "Session builds it")).toEqual({
    tone: "info",
    text: "Session builds it",
  });
  expect(statusOfMove("done", "Invoice paid")).toEqual({ tone: "good", text: "Invoice paid" });
  expect(statusOfMove("none", "Newsletter")).toBeNull();
  expect(statusOfMove("reader", "   ")).toBeNull();
  expect(oneLine("a\n  b ".repeat(60)).length).toBeLessThanOrEqual(80);
});

test("a live session that is working beats the model's answer for the same facts", () => {
  const working = [session({ state: "working" })];
  const stored = judged(working, "reader", "Reply to Anna");
  expect(statusOf(ACCOUNT, context(working), stored, NOW)).toEqual({
    tone: "info",
    text: "Being worked on",
  });
  for (const state of ["starting", "agents"]) {
    expect(settledStatus([session({ state })])).not.toBeNull();
  }
  expect(settledStatus([session({ state: "idle" })])).toBeNull();
});

test("a session that is archived does not count as working", () => {
  const away = [session({ state: "working", archived: true })];
  expect(settledStatus(away)).toBeNull();
  expect(statusOf(ACCOUNT, context(away), judged(away, "other", "Waiting for Anna"), NOW)).toEqual({
    tone: "warning",
    text: "Waiting for Anna",
  });
});

test("the model's answer for exactly these facts beats what the sessions say", () => {
  const sessions = [
    session({ brief: { done: [], next: [], blocked: [], blockedOnYou: ["Approve it"] } }),
  ];
  const stored = judged(sessions, "other", "Mail sent, waiting for Anna's reply");
  expect(statusOf(ACCOUNT, context(sessions), stored, NOW)).toEqual({
    tone: "warning",
    text: "Mail sent, waiting for Anna's reply",
  });
});

test("an answer given for other facts is not used, and the sessions speak instead", () => {
  const sessions = [
    session({ brief: { done: [], next: [], blocked: [], blockedOnYou: ["Approve it"] } }),
  ];
  const old: Judged = { key: "something-else", move: "done", line: "Finished" };
  expect(statusOf(ACCOUNT, context(sessions), old, NOW)).toEqual({
    tone: "critical",
    text: "Approve it",
  });
  expect(statusOf(ACCOUNT, context([]), old, NOW)).toBeNull();
});

test("an answer of none leaves what the sessions say, and then nothing", () => {
  const sessions = [session({ asksYou: true })];
  expect(statusOf(ACCOUNT, context(sessions), judged(sessions, "none", ""), NOW)).toEqual({
    tone: "critical",
    text: "Waiting for you",
  });
  expect(statusOf(ACCOUNT, context([]), judged([], "none", ""), NOW)).toBeNull();
  expect(statusOf(ACCOUNT, context([]), undefined, NOW)).toBeNull();
});

test("what the sessions say: blocked on you is red, blocked and snoozed amber, a question red", () => {
  const brief = (extra: Partial<NonNullable<ExtensionSession["brief"]>>) => ({
    done: [],
    next: [],
    blocked: [],
    blockedOnYou: [],
    ...extra,
  });
  const blocked = session({
    id: "a",
    brief: brief({ blocked: ["Waits for the printer (1a2b3c4d5e)"] }),
  });
  const onYou = session({ id: "b", brief: brief({ blockedOnYou: ["Choose the date"] }) });
  // blocked on you comes before blocked, whatever the order of the sessions
  expect(briefStatus([blocked, onYou], NOW)).toEqual({ tone: "critical", text: "Choose the date" });
  // a commit hash says nothing on a board
  expect(briefStatus([blocked], NOW)).toEqual({ tone: "warning", text: "Waits for the printer" });
  const until = new Date(NOW + 3 * 86_400_000).toISOString();
  expect(briefStatus([session({ snoozedUntil: until })], NOW)).toEqual({
    tone: "warning",
    text: `Snoozed until ${stockholmDate(NOW + 3 * 86_400_000)}`,
  });
  // a snooze that has ended says nothing, and nor does a session put away
  expect(briefStatus([session({ snoozedUntil: new Date(NOW - 1).toISOString() })], NOW)).toBeNull();
  expect(
    briefStatus(
      [session({ archived: true, asksYou: true, brief: brief({ blockedOnYou: ["Old"] }) })],
      NOW,
    ),
  ).toBeNull();
  expect(briefStatus([session({ asksYou: true })], NOW)).toEqual({
    tone: "critical",
    text: "Waiting for you",
  });
  expect(briefStatus([session()], NOW)).toBeNull();
});

test("the key is not made of the labels: starring or reading a mail asks nothing new", () => {
  const plain = face();
  const starred = parseFace("t1", {
    historyId: "999",
    messages: [
      {
        id: "m1",
        labelIds: ["INBOX", "STARRED"],
        internalDate: "1000",
        payload: {
          headers: [
            { name: "Subject", value: "Plans" },
            { name: "From", value: "Ada <a@x.se>" },
          ],
        },
      },
    ],
  });
  expect(plain.starred).toBe(false);
  expect(starred.starred).toBe(true);
  expect(starred.historyId).not.toBe(plain.historyId);
  expect(mailJudgeKey(ACCOUNT, starred, [], NOW)).toBe(mailJudgeKey(ACCOUNT, plain, [], NOW));
});

test("the key changes with a new message, the subject, the account and a session's facts", () => {
  const base = key([]);
  const more = face({
    more: [
      {
        id: "m2",
        labelIds: ["INBOX"],
        internalDate: "2000",
        payload: { headers: [{ name: "Subject", value: "Plans" }] },
      },
    ],
  });
  expect(key([], NOW, more)).not.toBe(base);
  expect(mailJudgeKey("other@example.com", face(), [], NOW)).not.toBe(base);
  const renamed = { ...face(), subject: "Plans, changed" };
  expect(key([], NOW, renamed)).not.toBe(base);
  const one = key([session()]);
  expect(key([session({ state: "working" })])).not.toBe(one);
  expect(
    key([session({ brief: { done: ["x"], next: [], blocked: [], blockedOnYou: [] } })]),
  ).not.toBe(one);
  expect(key([session({ snoozedUntil: "2026-12-20T10:00:00Z" })])).not.toBe(one);
  // whether a session asks the reader is not a fact the model is given
  expect(key([session({ asksYou: true })])).toBe(one);
});

test("the day is part of the key only for a mail with a session, and by Stockholm time", () => {
  const nextDay = NOW + 24 * 3_600_000;
  expect(key([], nextDay)).toBe(key([], NOW));
  expect(key([session()], nextDay)).not.toBe(key([session()], NOW));
  // 23:30 and 00:30 in Stockholm are 22:30 and 23:30 UTC: a UTC day would not change here
  const late = Date.parse("2026-12-14T23:30:00+01:00");
  const after = Date.parse("2026-12-15T00:30:00+01:00");
  expect(stockholmDay(late)).toBe("2026-12-14");
  expect(stockholmDay(after)).toBe("2026-12-15");
  expect(key([session()], late)).not.toBe(key([session()], after));
});
