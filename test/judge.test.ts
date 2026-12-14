/** The judge on a fake clock: what it asks, when it asks again, and what it does with bad answers. */

import { afterEach, expect, test } from "bun:test";
import type { ExtensionSession, LlmAnswer } from "@prifly/extension-api";
import { askQueue } from "../ask-queue";
import { createJudge, JUDGEMENTS_DOC, MOST_MAILS } from "../judge";
import { SCHEMA, SYSTEM } from "../judge-prompt";
import { mailKey } from "../mail-state";
import { SELF } from "./fake-gmail";
import { bySubject, deferred, fakeLlm, judgeAsks, ok, refused, sentOf } from "./fake-llm";
import {
  both,
  consider,
  keepJudge,
  logs,
  ONE,
  stars,
  start,
  stopJudges,
  T1,
  T2,
} from "./judge-world";
import { addMail, bareWorld, DAY, fakeClock, HOUR, MINUTE, reply, settle } from "./status-world";

afterEach(stopJudges);

test("the model gets subject, sender, whether it is starred, the newest messages and the sessions' lines", async () => {
  const parts = await start({
    sessions: [
      {
        ...ONE,
        brief: { done: ["Booked the room"], next: [], blocked: [], blockedOnYou: ["Pick a time"] },
      },
    ],
    links: {
      [ONE.id]: [{ account: SELF, thread: "t1", subject: "Plans för Tuesday", from: "Bob" }],
    },
  });
  await consider(parts);
  const [request] = judgeAsks(parts.llm);
  expect(request?.tier).toBe("balanced");
  expect(request?.system).toBe(SYSTEM);
  expect(request?.schema).toEqual(SCHEMA);
  const sent = sentOf(request);
  expect(sent.today).toBe("2026-12-14");
  const t1 = sent.mails.find((each) => each.mail === "t1");
  const t2 = sent.mails.find((each) => each.mail === "t2");
  expect(t1).toMatchObject({ subject: "Plans för Tuesday", from: "Bob", starred: false });
  expect(t1?.messages.map((each) => each.by)).toEqual(["Ada Lovelace", "Bob"]);
  expect(t1?.messages[0]?.text).toContain("Can we meet Tuesday?");
  expect(t1?.messages[0]?.at).toBe("2026-10-05T07:00:00.000Z");
  expect(t1?.sessions[0]).toMatchObject({
    title: "Plan Tuesday",
    blockedOnYou: ["Pick a time"],
    done: ["Booked the room"],
  });
  expect(t2).toMatchObject({ subject: "Invoice question", from: "Dana", starred: true });
  expect(t2?.sessions).toEqual([]);
  // no attachments, and nothing else of the mail's own
  expect(request?.prompt).not.toContain("logo.png");
  expect(request?.prompt).not.toContain("invoice.pdf");
  expect(request?.prompt).not.toContain("attachment");
  // reading a thread for the model marks nothing as read
  expect(parts.connections.requests.filter((each) => each.method !== "GET")).toEqual([]);
});

test("only the newest 4 messages that are not drafts or trashed go, at most 1500 characters each", async () => {
  const parts = await start({
    mailbox: (gmail) => {
      both(gmail);
      reply(gmail, "t1", {
        from: `Jimmy <${SELF}>`,
        text: "x".repeat(2000),
        labels: ["SENT"],
        at: 1_790_000_000_000,
      });
      reply(gmail, "t1", {
        from: "Eva <eva@example.com>",
        text: "A draft of mine",
        labels: ["DRAFT"],
      });
      reply(gmail, "t1", { from: "Eva <eva@example.com>", text: "Thrown away", labels: ["TRASH"] });
      reply(gmail, "t1", { from: "Eva <eva@example.com>", text: "Sixth", labels: ["INBOX"] });
      reply(gmail, "t1", { from: "Eva <eva@example.com>", text: "Seventh", labels: ["INBOX"] });
    },
  });
  await consider(parts);
  const t1 = sentOf(judgeAsks(parts.llm)[0]).mails.find((each) => each.mail === "t1");
  expect(t1?.messages.map((each) => each.by)).toEqual(["Bob", "the reader", "Eva", "Eva"]);
  expect(t1?.messages[1]?.text).toBe("x".repeat(1500));
  expect(t1?.messages.map((each) => each.text).join(" ")).not.toContain("draft");
  expect(t1?.messages.map((each) => each.text).join(" ")).not.toContain("Thrown");
  expect(t1?.messages.at(-1)?.text).toBe("Seventh");
});

test("a mail in both columns is asked about once, and both columns are judged", async () => {
  const parts = await start({
    mailbox: (gmail) => {
      stars(gmail, "t1");
      addMail(gmail, "t3", "Newsletter", {
        from: "Shop <s@example.com>",
        text: "Sale",
        labels: ["INBOX", "UNREAD"],
      });
    },
  });
  await consider(parts);
  const mails = sentOf(judgeAsks(parts.llm)[0])
    .mails.map((each) => each.mail)
    .sort();
  expect(mails).toEqual(["t1", "t3"]);
  expect(judgeAsks(parts.llm).length).toBe(1);
});

test("the answers are colours on the mail, drawn again once, and kept in api.state", async () => {
  const parts = await start({
    reply: bySubject({
      "Plans för Tuesday": ["reader", "Answer Ada about Tuesday"],
      "Invoice question": ["other", "Mail sent, waiting for Dana's reply"],
    }),
  });
  await consider(parts);
  expect(parts.judge.stored(T1)).toMatchObject({
    move: "reader",
    line: "Answer Ada about Tuesday",
  });
  expect(parts.judge.stored(T2)).toMatchObject({ move: "other" });
  expect(parts.llm.changed).toEqual(["mail"]);
  const kept = await parts.fake.api.state?.get<{ answers: Record<string, unknown> }>(
    JUDGEMENTS_DOC,
  );
  expect(Object.keys(kept?.answers ?? {}).sort()).toEqual([T1, T2].sort());
});

test("answers that change no status do not tell prifly to draw again", async () => {
  const parts = await start();
  await consider(parts);
  expect(judgeAsks(parts.llm).length).toBe(1);
  expect(parts.llm.changed).toEqual([]);
  // and they are kept, so the same mails are not asked about again
  parts.clock.advance(HOUR);
  await consider(parts);
  expect(judgeAsks(parts.llm).length).toBe(1);
});

test("starring or marking a mail read asks nothing new; a new message does", async () => {
  const parts = await start();
  await consider(parts);
  expect(judgeAsks(parts.llm).length).toBe(1);
  parts.gmail.change("t1", (messages) => {
    const last = messages.at(-1);
    if (last !== undefined) last["labelIds"] = ["INBOX", "STARRED"];
  });
  await parts.mail.refresh(true);
  parts.clock.advance(10 * MINUTE);
  await consider(parts);
  expect(judgeAsks(parts.llm).length).toBe(1);
  reply(parts.gmail, "t1", {
    from: "Ada Lovelace <ada@example.com>",
    text: "One more thing",
    labels: ["INBOX", "UNREAD"],
  });
  await parts.mail.refresh(true);
  await consider(parts);
  const asks = judgeAsks(parts.llm);
  expect(asks.length).toBe(2);
  expect(sentOf(asks[1]).mails.map((each) => each.mail)).toEqual(["t1"]);
});

test("a mail with a session is asked about again when the day changes, one without is not", async () => {
  const parts = await start({
    sessions: [ONE],
    links: {
      [ONE.id]: [{ account: SELF, thread: "t1", subject: "Plans för Tuesday", from: "Bob" }],
    },
  });
  await consider(parts);
  expect(sentOf(judgeAsks(parts.llm)[0]).mails.length).toBe(2);
  parts.clock.advance(DAY);
  await consider(parts);
  const asks = judgeAsks(parts.llm);
  expect(asks.length).toBe(2);
  expect(sentOf(asks[1]).mails.map((each) => each.mail)).toEqual(["t1"]);
  expect(sentOf(asks[1]).today).toBe("2026-12-15");
});

test("a session's change of status lines asks again, a session at work does not need the model", async () => {
  const sessions: ExtensionSession[] = [{ ...ONE }];
  const parts = await start({
    sessions,
    links: {
      [ONE.id]: [{ account: SELF, thread: "t1", subject: "Plans för Tuesday", from: "Bob" }],
    },
  });
  await consider(parts);
  expect(judgeAsks(parts.llm).length).toBe(1);
  sessions[0] = {
    ...ONE,
    brief: { done: [], next: [], blocked: [], blockedOnYou: ["Pick a time"] },
  };
  Object.assign(parts.fake.api, {
    session: (id: string) => sessions.find((each) => each.id === id) ?? null,
  });
  parts.clock.advance(3 * MINUTE);
  await consider(parts);
  expect(judgeAsks(parts.llm).length).toBe(2);
  // working: no model is needed for blue, so the mail is left out of the ask
  sessions[0] = { ...ONE, state: "working" };
  parts.clock.advance(3 * MINUTE);
  await consider(parts);
  expect(judgeAsks(parts.llm).length).toBe(2);
});

test("up to 40 mails go in one ask; the rest are asked about when the wait ends, every one once", async () => {
  const parts = await start({
    mailbox: (gmail) => {
      for (let n = 0; n < 45; n++) {
        addMail(gmail, `n${n}`, `Mail ${n}`, {
          from: "Shop <s@example.com>",
          text: `Hello ${n}`,
          labels: ["INBOX", "UNREAD"],
          at: 1_790_000_000_000 + n,
        });
      }
    },
  });
  await consider(parts);
  expect(sentOf(judgeAsks(parts.llm)[0]).mails.length).toBe(MOST_MAILS);
  // asked again by a timer prifly's `choices` answers to, not at once
  expect(parts.clock.waiting()).toEqual([2 * MINUTE]);
  await consider(parts);
  expect(judgeAsks(parts.llm).length).toBe(1);
  parts.clock.advance(2 * MINUTE);
  parts.clock.fire();
  expect(parts.llm.changed).toEqual(["mail"]);
  await consider(parts);
  const asks = judgeAsks(parts.llm);
  expect(asks.length).toBe(2);
  const all = asks.flatMap((each) => sentOf(each).mails.map((mail) => mail.mail));
  expect(new Set(all).size).toBe(all.length);
  expect(all.length).toBe(46);
  // newest first: what the first ask left over is the oldest
  expect(sentOf(asks[1]).mails.map((each) => each.mail)).toEqual([
    "n5",
    "n4",
    "n3",
    "n2",
    "n1",
    "n0",
  ]);
});

test("a thread that cannot be read is left out of this run, not asked about with no text", async () => {
  const parts = await start();
  parts.gmail.threads.delete("t2");
  await consider(parts);
  expect(sentOf(judgeAsks(parts.llm)[0]).mails.map((each) => each.mail)).toEqual(["t1"]);
  // it is still due: asked about once its thread reads again
  expect(logs(parts, "judged")[0]).toMatchObject({ mails: 1, outcome: "ok" });
  reply(parts.gmail, "t2", { from: "Dana <dana@example.com>", text: "Is the invoice paid?" });
  parts.clock.advance(3 * MINUTE);
  await consider(parts);
  const asks = judgeAsks(parts.llm);
  expect(asks.length).toBe(2);
  expect(sentOf(asks[1]).mails.map((each) => each.mail)).toEqual(["t2"]);
});

test("when no thread can be read nothing is asked, and it is tried again after the wait", async () => {
  const parts = await start();
  parts.gmail.threads.clear();
  await consider(parts);
  expect(parts.llm.requests).toEqual([]);
  expect(logs(parts, "judged")).toEqual([{ mails: 0, ms: 0, outcome: "threads-failed" }]);
  expect(parts.clock.waiting()).toEqual([10 * MINUTE]);
});

test("a refusal is not asked again for an hour, and says nothing in the log but the outcome", async () => {
  const parts = await start({ reply: () => refused("not-allowed") });
  await consider(parts);
  expect(judgeAsks(parts.llm).length).toBe(1);
  expect(logs(parts, "judged")).toEqual([{ mails: 2, ms: 0, outcome: "not-allowed" }]);
  expect(parts.clock.waiting()).toEqual([]);
  parts.clock.advance(59 * MINUTE);
  await consider(parts);
  expect(judgeAsks(parts.llm).length).toBe(1);
  parts.clock.advance(2 * MINUTE);
  await consider(parts);
  expect(judgeAsks(parts.llm).length).toBe(2);
  expect(parts.llm.changed).toEqual([]);
});

const bad: [string, () => LlmAnswer | Promise<LlmAnswer>, string][] = [
  ["a failing model", () => refused("failed"), "failed"],
  ["no model set up", () => refused("no-model"), "no-model"],
  ["a model that is busy", () => refused("capped"), "capped"],
  ["a model that throws", () => Promise.reject(new Error("boom")), "threw"],
  ["an answer that is not JSON", () => ok("Sorry, I cannot do that."), "bad-answer"],
  ["an answer of the wrong shape", () => ok(JSON.stringify({ cards: [] })), "bad-answer"],
  ["an answer with a row that is not one", () => ok(JSON.stringify({ mails: [1] })), "bad-answer"],
];

for (const [name, answer, outcome] of bad) {
  test(`${name}: nothing is kept or drawn, and it is tried again after ten minutes`, async () => {
    const parts = await start({ reply: answer });
    await consider(parts);
    expect(logs(parts, "judged")[0]).toMatchObject({ outcome });
    expect(parts.judge.stored(T1)).toBeUndefined();
    expect(parts.llm.changed).toEqual([]);
    expect(await parts.fake.api.state?.get(JUDGEMENTS_DOC)).toBeUndefined();
    const hour = outcome === "no-model" ? 60 : 10;
    expect(parts.clock.waiting()).toEqual(outcome === "no-model" ? [] : [10 * MINUTE]);
    parts.clock.advance((hour - 1) * MINUTE);
    await consider(parts);
    expect(judgeAsks(parts.llm).length).toBe(1);
    parts.clock.advance(2 * MINUTE);
    await consider(parts);
    expect(judgeAsks(parts.llm).length).toBe(2);
  });
}

test("an answer that arrives after stop changes nothing", async () => {
  const gate = deferred<LlmAnswer>();
  const parts = await start({ reply: () => gate.promise });
  await consider(parts);
  expect(judgeAsks(parts.llm).length).toBe(1);
  parts.judge.stop();
  gate.resolve(
    bySubject({ "Plans för Tuesday": ["reader", "Answer Ada"] })(
      judgeAsks(parts.llm)[0] ?? ({} as never),
    ),
  );
  await settle();
  expect(parts.judge.stored(T1)).toBeUndefined();
  expect(parts.llm.changed).toEqual([]);
  expect(await parts.fake.api.state?.get(JUDGEMENTS_DOC)).toBeUndefined();
  expect(logs(parts, "judged")).toEqual([]);
});

test("an answer that arrives after the extension was replaced changes nothing", async () => {
  const gate = deferred<LlmAnswer>();
  const llm = fakeLlm(() => gate.promise);
  const made = await bareWorld({ llm, mailbox: both });
  let current: typeof made.mail | null = made.mail;
  const clock = fakeClock();
  const judge = createJudge(made.fake.api, {
    world: () => current,
    ask: askQueue(made.fake.api),
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  keepJudge(judge);
  await settle();
  judge.consider();
  await settle();
  current = null;
  gate.resolve(
    bySubject({ "Plans för Tuesday": ["reader", "Answer Ada"] })(llm.requests[0] ?? ({} as never)),
  );
  await settle();
  expect(judge.stored(T1)).toBeUndefined();
  expect(llm.changed).toEqual([]);
});

test("kept answers are read at the next start, and a mail that left the board is forgotten", async () => {
  const state = new Map<string, string>();
  const first = await start({
    state,
    reply: bySubject({ "Plans för Tuesday": ["reader", "Answer Ada"] }),
  });
  await consider(first);
  first.judge.stop();
  const again = await start({ state, mailbox: both, reply: bySubject({}) });
  expect(again.judge.stored(T1)).toMatchObject({ move: "reader", line: "Answer Ada" });
  await consider(again);
  expect(judgeAsks(again.llm)).toEqual([]);
  // t1 is read and archived: off the board; a new mail makes a run, which prunes what is gone
  again.gmail.change("t1", (messages) => {
    for (const each of messages) each["labelIds"] = [];
  });
  addMail(again.gmail, "t9", "Something new", {
    from: "Eva <eva@example.com>",
    text: "Hi",
    labels: ["INBOX", "UNREAD"],
  });
  await again.mail.refresh(true);
  await consider(again);
  expect(judgeAsks(again.llm).length).toBe(1);
  expect(again.judge.stored(T1)).toBeUndefined();
  const kept =
    (await again.fake.api.state?.get<{ answers: Record<string, unknown> }>(JUDGEMENTS_DOC))
      ?.answers ?? {};
  expect(Object.keys(kept)).not.toContain(T1);
  expect(Object.keys(kept)).toContain(mailKey(SELF, "t9"));
});

test("a board that goes empty during a run forgets nothing", async () => {
  const gate = deferred<void>();
  const answers = bySubject({
    "Plans för Tuesday": ["reader", "Answer Ada"],
    "Something new": ["reader", "Read the news"],
  });
  const first = await start({ reply: answers });
  await consider(first);
  expect(first.judge.stored(T1)).toMatchObject({ move: "reader" });
  addMail(first.gmail, "t9", "Something new", {
    from: "Eva <eva@example.com>",
    text: "Hi",
    labels: ["INBOX", "UNREAD"],
  });
  await first.mail.refresh(true);
  first.llm.reply = async (request) => {
    await gate.promise;
    return answers(request);
  };
  first.clock.advance(HOUR);
  await consider(first);
  expect(judgeAsks(first.llm).length).toBe(2);
  // the mailbox is read as empty while the ask is out
  first.gmail.threads.clear();
  await first.mail.refresh(true);
  gate.resolve();
  await settle();
  expect(first.judge.stored(mailKey(SELF, "t9"))).toMatchObject({ move: "reader" });
  expect(first.judge.stored(T1)).toMatchObject({ move: "reader" });
});

test("a failing store does not keep the new colours off the board", async () => {
  const parts = await start({
    reply: bySubject({ "Plans för Tuesday": ["reader", "Answer Ada"] }),
  });
  const state = parts.fake.api.state;
  if (state === undefined) throw new Error("no state");
  state.update = () => Promise.reject(new Error("disk full"));
  await consider(parts);
  expect(parts.judge.stored(T1)).toMatchObject({ move: "reader" });
  expect(parts.llm.changed).toEqual(["mail"]);
  expect(logs(parts, "judged")).toEqual([{ mails: 2, ms: 0, outcome: "ok" }]);
  expect(logs(parts, "judgements_not_kept").length).toBe(1);
  expect(logs(parts, "judge_crashed")).toEqual([]);
});
