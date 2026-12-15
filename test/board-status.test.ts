/** The board with a status on each mail: what the reader sees, and what the board never waits for. */

import { afterEach, expect, test } from "bun:test";
import type { ExtensionSession, LaunchBoard, LlmAnswer } from "@prifly/extension-api";
import * as extension from "../index";
import type { StatusChoice } from "../launch-status";
import type { FakeGmail } from "./fake-gmail";
import {
  bySubject,
  deferred,
  fakeLlm,
  judgeAsks,
  ok,
  type Prifly,
  prifly,
  refused,
  sentOf,
} from "./fake-llm";
import { reply } from "./status-world";
import { world } from "./world";

const T1 = "jimmy@example.com/t1";
const T2 = "jimmy@example.com/t2";
const BRIEF = { done: [], next: [], blocked: [], blockedOnYou: [] };
const ONE: ExtensionSession = { id: "sess-one", title: "Plan Tuesday", cwd: "/", state: "idle" };

let stop: (() => void) | undefined;
afterEach(() => stop?.());

const star = (gmail: FakeGmail, thread: string) =>
  gmail.change(thread, (messages) => {
    const last = messages.at(-1);
    if (last !== undefined) last["labelIds"] = [...(last["labelIds"] as string[]), "STARRED"];
  });

/** The state of a prifly in which this session was linked to Ada's mail before. */
const linked = (): Map<string, string> =>
  new Map([
    [
      "mail-board",
      JSON.stringify({
        links: {
          [ONE.id]: [
            {
              account: "jimmy@example.com",
              thread: "t1",
              subject: "Plans för Tuesday",
              from: "Bob",
            },
          ],
        },
        openedAt: 0,
      }),
    ],
  ]);

function started(
  llm: ReturnType<typeof fakeLlm>,
  options: {
    has?: Prifly;
    sessions?: ExtensionSession[];
    mailbox?: (gmail: FakeGmail) => void;
    linked?: boolean;
  } = {},
) {
  const w = world({
    state: options.linked === true ? linked() : new Map(),
    sessions: options.sessions ?? [ONE],
    mailbox: (gmail) => {
      star(gmail, "t2");
      options.mailbox?.(gmail);
    },
    extend: prifly(llm, options.has),
  });
  stop = w.stop;
  return w;
}

async function board(): Promise<{ board: LaunchBoard; items: StatusChoice[] }> {
  const got = await extension.choices("mail", "");
  if (Array.isArray(got)) throw new Error(`a list, not a board: ${got[0]?.title}`);
  return { board: got, items: got.items as StatusChoice[] };
}

const statusOf = (items: StatusChoice[], key: string) =>
  items.find((each) => each.key === key)?.status;

async function until(holds: () => boolean): Promise<void> {
  for (let tries = 0; tries < 1000 && !holds(); tries++) await Bun.sleep(1);
  expect(holds()).toBe(true);
}

test("the board is drawn at once with what is known, and drawn again when the model has answered", async () => {
  const gate = deferred<LlmAnswer>();
  const llm = fakeLlm(() => gate.promise);
  started(llm);
  const first = await board();
  // the model is still thinking: no status, and prifly was not told anything changed
  expect(first.items.map((each) => each.status)).toEqual([undefined, undefined]);
  await until(() => llm.requests.length === 1);
  expect(llm.changed).toEqual([]);
  // ...and the cards say so, until it has answered
  expect(llm.progress).toEqual(["mail"]);
  expect((await board()).items.map((each) => each.status?.text)).toEqual([
    "Asking the model whose move it is…",
    "Asking the model whose move it is…",
  ]);
  gate.resolve(
    bySubject({
      "Plans för Tuesday": ["reader", "Answer Ada about Tuesday"],
      "Invoice question": ["other", "Mail sent, waiting for Dana's reply"],
    })(llm.requests[0] ?? ({} as never)),
  );
  await until(() => llm.changed.length === 1);
  expect(llm.changed).toEqual(["mail"]);
  const second = await board();
  expect(statusOf(second.items, T1)).toEqual({
    tone: "critical",
    text: "Answer Ada about Tuesday",
  });
  expect(statusOf(second.items, T2)).toEqual({
    tone: "warning",
    text: "Mail sent, waiting for Dana's reply",
  });
});

test("reader is red, other amber, done green, and a mail that asks nothing has no colour", async () => {
  const llm = fakeLlm(
    bySubject({
      "Plans för Tuesday": ["done", "Meeting booked for Tuesday"],
      "Invoice question": ["none", ""],
    }),
  );
  started(llm);
  await board();
  await until(() => llm.changed.length === 1);
  const { items } = await board();
  expect(statusOf(items, T1)).toEqual({ tone: "good", text: "Meeting booked for Tuesday" });
  expect(statusOf(items, T2)).toBeUndefined();
  expect("status" in (items.find((each) => each.key === T2) ?? {})).toBe(false);
});

test("a session at work shows blue at once, and its mail is not sent to the model", async () => {
  const llm = fakeLlm(bySubject({ "Invoice question": ["reader", "Pay Dana's invoice"] }));
  started(llm, { sessions: [{ ...ONE, state: "working" }], linked: true });
  const { items } = await board();
  expect(statusOf(items, T1)).toEqual({ tone: "info", text: "Being worked on" });
  await until(() => judgeAsks(llm).length === 1);
  expect(sentOf(judgeAsks(llm)[0]).mails.map((each) => each.mail)).toEqual(["t2"]);
});

test("the model's answer for the mail beats what its session says; the session says it before an answer", async () => {
  const llm = fakeLlm(
    bySubject({ "Plans för Tuesday": ["other", "Mail sent, waiting for Ada's reply"] }),
  );
  started(llm, {
    sessions: [{ ...ONE, brief: { ...BRIEF, blockedOnYou: ["Pick a time"] } }],
    linked: true,
  });
  // what the session says is there before the model has been heard
  expect(statusOf((await board()).items, T1)).toEqual({ tone: "critical", text: "Pick a time" });
  await until(() => llm.changed.length > 0);
  expect(statusOf((await board()).items, T1)).toEqual({
    tone: "warning",
    text: "Mail sent, waiting for Ada's reply",
  });
});

test("a model that refuses, fails or answers badly leaves what the sessions say", async () => {
  const answers: [string, () => LlmAnswer][] = [
    ["refused", () => refused("not-allowed")],
    ["failing", () => refused("failed")],
    ["bad", () => ok("not json")],
  ];
  for (const [, answer] of answers) {
    const llm = fakeLlm(answer);
    const w = started(llm, { sessions: [{ ...ONE, asksYou: true }], linked: true });
    await board();
    await until(() => judgeAsks(llm).length === 1);
    await Bun.sleep(5);
    const { items } = await board();
    expect(statusOf(items, T1)).toEqual({ tone: "critical", text: "Waiting for you" });
    expect(statusOf(items, T2)).toBeUndefined();
    expect(llm.changed).toEqual([]);
    w.stop();
  }
});

test("a long line from the model is cut to one line of at most 80 characters", async () => {
  const llm = fakeLlm(
    bySubject({ "Invoice question": ["reader", `Pay\nthe   invoice ${"very ".repeat(40)}soon`] }),
  );
  started(llm);
  await board();
  await until(() => llm.changed.length === 1);
  const text = statusOf((await board()).items, T2)?.text ?? "";
  expect(text.length).toBeLessThanOrEqual(80);
  expect(text).not.toContain("\n");
  expect(text).toStartWith("Pay the invoice very");
});

const older: [string, Prifly][] = [
  ["without launch-status", { launchStatus: false }],
  ["without llm-ask", { llmAsk: false }],
  ["without either", { launchStatus: false, llmAsk: false, sessionFacts: false }],
];

for (const [name, has] of older) {
  test(`on a prifly ${name} the board is exactly as it was`, async () => {
    const sessions = [
      { ...ONE, asksYou: true, brief: { ...BRIEF, blockedOnYou: ["Pick a time"] } },
    ];
    const plain = world({ state: linked(), sessions, mailbox: (gmail) => star(gmail, "t2") });
    stop = plain.stop;
    const before = (await board()).items;
    plain.stop();

    const llm = fakeLlm(bySubject({ "Invoice question": ["reader", "Pay Dana's invoice"] }));
    started(llm, { has, sessions, linked: true });
    const now = (await board()).items;
    await Bun.sleep(10);
    expect(now).toEqual(before);
    for (const item of now) expect("status" in item).toBe(false);
    expect(now.flatMap((each) => each.actions ?? []).map((each) => each.id)).not.toContain(
      "find-session",
    );
    expect(llm.requests).toEqual([]);
    expect(llm.changed).toEqual([]);
  });
}

test("the menu of a mail with no session has Find its session above Link to session", async () => {
  started(fakeLlm());
  const { items } = await board();
  const one = items.find((each) => each.key === T1);
  expect(one?.actions?.map((each) => [each.id, each.disabled ?? false])).toEqual([
    ["star", false],
    ["read", false],
    ["archive", false],
    ["find-session", false],
    ["link", false],
  ]);
});

test("a new message in a mail does not make the model be asked again before the wait is over", async () => {
  const llm = fakeLlm(bySubject({}));
  const w = started(llm);
  await board();
  await until(() => judgeAsks(llm).length === 1);
  reply(w.gmail, "t1", {
    from: "Ada <ada@example.com>",
    text: "More",
    labels: ["INBOX", "UNREAD"],
  });
  await extension.action(T1, "read");
  await board();
  await Bun.sleep(10);
  // two minutes between asks: it is the timer's job, not this board's
  expect(judgeAsks(llm).length).toBe(1);
});

test("linking a session keeps the mail's line until the answer for the new facts comes", async () => {
  const llm = fakeLlm(bySubject({ "Plans för Tuesday": ["reader", "Answer Ada about Tuesday"] }));
  started(llm);
  await board();
  await until(() => llm.changed.length === 1);
  expect(statusOf((await board()).items, T1)?.text).toBe("Answer Ada about Tuesday");
  await extension.action(T1, "link", { sessionId: ONE.id });
  // the session changes the key, and the wait keeps the new ask away: the line stays
  const after = (await board()).items.find((each) => each.key === T1);
  expect(after?.started).toBe(true);
  expect(after?.status).toEqual({ tone: "critical", text: "Answer Ada about Tuesday" });
  expect(judgeAsks(llm).length).toBe(1);
});
