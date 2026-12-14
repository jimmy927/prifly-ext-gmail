/** "Find its session": looking, found, none found, link, "Not its session", and never that session again. */

import { afterEach, expect, test } from "bun:test";
import type { ExtensionSession, LaunchBoard, LlmAnswer } from "@prifly/extension-api";
import { askQueue } from "../ask-queue";
import { ANSWER_MS, createFinder, MOST_SESSIONS, parseFound } from "../find-session";
import * as extension from "../index";
import type { StatusChoice } from "../launch-status";
import { mailKey, parseState } from "../mail-state";
import type { FakeGmail } from "./fake-gmail";
import {
  deferred,
  type Found,
  fakeLlm,
  findAsks,
  finds,
  judgeAsks,
  ok,
  type Prifly,
  prifly,
  refused,
} from "./fake-llm";
import { bareWorld, fakeClock, settle } from "./status-world";
import { world } from "./world";

const ACCOUNT = "jimmy@example.com";
const T1 = mailKey(ACCOUNT, "t1");
const T2 = mailKey(ACCOUNT, "t2");
const ONE: ExtensionSession = {
  id: "sess-one",
  title: "Plan Tuesday",
  cwd: "/home/jimmy/src/plans",
  branch: "plan-tuesday",
  state: "idle",
  brief: {
    done: ["Booked the room"],
    next: ["Send the agenda"],
    blocked: [],
    blockedOnYou: ["Pick a time"],
  },
};
const TWO: ExtensionSession = { id: "sess-two", title: "Invoices", cwd: "/", state: "idle" };

let stop: (() => void) | undefined;
afterEach(() => stop?.());

const star = (gmail: FakeGmail, thread: string) =>
  gmail.change(thread, (messages) => {
    const last = messages.at(-1);
    if (last !== undefined) last["labelIds"] = [...(last["labelIds"] as string[]), "STARRED"];
  });

function started(
  llm: ReturnType<typeof fakeLlm>,
  options: { has?: Prifly; sessions?: ExtensionSession[]; state?: Map<string, string> } = {},
) {
  const state = options.state ?? new Map<string, string>();
  const w = world({
    state,
    sessions: options.sessions ?? [ONE, TWO],
    mailbox: (gmail) => star(gmail, "t2"),
    extend: prifly(llm, options.has),
  });
  stop = w.stop;
  return { ...w, kept: state };
}

async function board(): Promise<StatusChoice[]> {
  const got = (await extension.choices("mail", "")) as LaunchBoard;
  return got.items as StatusChoice[];
}

const mail = async (key: string): Promise<StatusChoice | undefined> =>
  (await board()).find((each) => each.key === key);

const ids = (item: StatusChoice | undefined) => item?.actions?.map((each) => each.id);

async function until(holds: () => boolean): Promise<void> {
  for (let tries = 0; tries < 1000 && !holds(); tries++) await Bun.sleep(1);
  expect(holds()).toBe(true);
}

const stateOf = (kept: Map<string, string>) =>
  parseState(JSON.parse(kept.get("mail-board") ?? "{}"));

test("a mail with no session has Find its session above Link to session; one with a session has not", async () => {
  const llm = fakeLlm();
  const w = started(llm);
  expect(ids(await mail(T1))).toEqual(["star", "read", "archive", "find-session", "link"]);
  await extension.action(T1, "link", { sessionId: ONE.id });
  expect(ids(await mail(T1))).toEqual(["star", "read", "archive", "link"]);
  expect(w.writes()).toEqual([]);
});

test("looking, then the question with its two answers first in the menu, and nothing linked yet", async () => {
  const gate = deferred<LlmAnswer>();
  const llm = fakeLlm(async (request) => {
    // only the finder's ask is held; the judge's is answered at once
    if (request.system.startsWith("You find")) await gate.promise;
    return finds("Plan Tuesday")(request);
  });
  const w = started(llm);
  await board();
  const said = await extension.action(T1, "find-session");
  expect(said).toBe("Looking for the session of “Plans för Tuesday”.");
  const looking = await mail(T1);
  expect(looking?.status).toEqual({ tone: "muted", text: "Looking for its session…" });
  expect(looking?.actions?.find((each) => each.id === "find-session")?.disabled).toBe(true);
  // the same click again does not ask twice
  await extension.action(T1, "find-session");
  gate.resolve(ok(""));
  await until(() => llm.changed.length > 0);
  const found = await mail(T1);
  expect(found?.status).toEqual({ tone: "critical", text: "Is “Plan Tuesday” its session?" });
  expect(found?.actions?.slice(0, 2)).toEqual([
    { id: "accept-session:sess-one", label: "Link to “Plan Tuesday”" },
    { id: "reject-session:sess-one", label: "Not its session" },
  ]);
  expect(ids(found)).toEqual([
    "accept-session:sess-one",
    "reject-session:sess-one",
    "star",
    "read",
    "archive",
    "link",
  ]);
  expect(findAsks(llm).length).toBe(1);
  // asking is not linking
  expect(stateOf(w.kept).links).toEqual({});
  expect(w.fake.shown.at(-1)?.bySession[ONE.id]).toBeUndefined();
});

test("the suggested session can be opened first: nothing is linked and the mail keeps asking", async () => {
  const llm = fakeLlm(finds("Plan Tuesday"));
  const w = started(llm);
  const opened: string[] = [];
  Object.assign(w.fake.api, {
    features: [...(w.fake.api.features ?? []), "open-session"],
    openSession: (id: string) => void opened.push(id),
  });
  await board();
  await extension.action(T1, "find-session");
  await until(() => llm.changed.length > 0);
  expect((await mail(T1))?.actions?.slice(0, 3)).toEqual([
    { id: "open-session:sess-one", label: "Open “Plan Tuesday”" },
    { id: "accept-session:sess-one", label: "Link to “Plan Tuesday”" },
    { id: "reject-session:sess-one", label: "Not its session" },
  ]);
  const said = extension.action(T1, "open-session:sess-one");
  // prifly allows it only within the click: it is called before anything is awaited
  expect(opened).toEqual(["sess-one"]);
  expect(await said).toBe("“Plan Tuesday” is open behind the board: press Escape to see it.");
  expect(stateOf(w.kept).links).toEqual({});
  const after = await mail(T1);
  expect(after?.status).toEqual({ tone: "critical", text: "Is “Plan Tuesday” its session?" });
  expect(ids(after)?.[0]).toBe("open-session:sess-one");
  await expect(extension.action(T1, "open-session:gone")).rejects.toThrow(
    "That session is no longer in prifly.",
  );
  expect(opened).toEqual(["sess-one"]);
});

test("Link to “X” links it, and the mail goes back to its usual line", async () => {
  const llm = fakeLlm(finds("Plan Tuesday"));
  const w = started(llm);
  await board();
  await extension.action(T1, "find-session");
  await until(() => llm.changed.length > 0);
  expect(await extension.action(T1, "accept-session:sess-one")).toBe("Linked to Plan Tuesday.");
  expect(Object.keys(stateOf(w.kept).links)).toEqual([ONE.id]);
  const after = await mail(T1);
  expect(after?.started).toBe(true);
  expect(after?.status?.text).not.toContain("its session");
  expect(ids(after)).toEqual(["star", "read", "archive", "link"]);
  expect(w.fake.shown.at(-1)?.bySession[ONE.id]?.[0]?.key).toBe(T1);
});

test("Not its session is remembered: that session is never suggested for that mail again", async () => {
  const llm = fakeLlm(finds("Plan Tuesday"));
  const w = started(llm, { sessions: [ONE] });
  await board();
  await extension.action(T1, "find-session");
  await until(() => llm.changed.length > 0);
  expect(await extension.action(T1, "reject-session:sess-one")).toBe(
    "“Plan Tuesday” will not be suggested for “Plans för Tuesday” again.",
  );
  expect(stateOf(w.kept).links).toEqual({});
  expect(stateOf(w.kept).unlinked).toEqual({ [ONE.id]: [T1] });
  expect(ids(await mail(T1))).toContain("find-session");
  expect((await mail(T1))?.status).toBeUndefined();
  // the only session there is was said no to: no model is asked, and the mail says so
  const before = findAsks(llm).length;
  await extension.action(T1, "find-session");
  await until(() => llm.changed.length > 1);
  expect(findAsks(llm).length).toBe(before);
  expect((await mail(T1))?.status).toEqual({ tone: "muted", text: "No session found for it" });
});

test("a session that was said no to is left out of the next ask, the others stay in", async () => {
  const llm = fakeLlm(finds("Plan Tuesday"));
  started(llm);
  await board();
  await extension.action(T1, "find-session");
  await until(() => llm.changed.length > 0);
  await extension.action(T1, "reject-session:sess-one");
  llm.reply = finds("");
  await extension.action(T1, "find-session");
  await until(() => findAsks(llm).length === 2);
  const second = JSON.parse(findAsks(llm)[1]?.prompt ?? "{}") as Found;
  expect(second.sessions.map((each) => each.title)).toEqual(["Invoices"]);
});

test("a session unlinked by hand is not suggested for that mail, and linking it by hand clears that", async () => {
  const llm = fakeLlm(finds(""));
  const w = started(llm);
  await board();
  await extension.action(T1, "link", { sessionId: ONE.id });
  await extension.action(T1, `unlink:${ONE.id}`);
  expect(stateOf(w.kept).unlinked).toEqual({ [ONE.id]: [T1] });
  await extension.action(T1, "find-session");
  await until(() => findAsks(llm).length === 1);
  const asked = JSON.parse(findAsks(llm)[0]?.prompt ?? "{}") as Found;
  expect(asked.sessions.map((each) => each.title)).toEqual(["Invoices"]);
  await extension.action(T1, "link", { sessionId: ONE.id });
  expect(stateOf(w.kept).unlinked).toEqual({});
  // and Link to “X” of a suggestion clears it the same way
  await extension.action(T1, `unlink:${ONE.id}`);
  await extension.action(T1, `accept-session:${ONE.id}`);
  expect(stateOf(w.kept).unlinked).toEqual({});
  expect(Object.keys(stateOf(w.kept).links)).toEqual([ONE.id]);
});

test("a session no for one mail is still a candidate for another", async () => {
  const llm = fakeLlm(finds("Plan Tuesday"));
  started(llm, { sessions: [ONE] });
  await board();
  await extension.action(T1, "find-session");
  await until(() => llm.changed.length > 0);
  await extension.action(T1, "reject-session:sess-one");
  await extension.action(T2, "find-session");
  await until(() => findAsks(llm).length === 2);
  expect((await mail(T2))?.status).toEqual({
    tone: "critical",
    text: "Is “Plan Tuesday” its session?",
  });
});

test("the model gets the mail and, for each session, its title, folder, branch, status lines and the mails it is on", async () => {
  const llm = fakeLlm(finds(""));
  started(llm);
  await board();
  await extension.action(T1, "link", { sessionId: ONE.id });
  await extension.action(T2, "find-session");
  await until(() => findAsks(llm).length === 1);
  const [request] = findAsks(llm);
  expect(request?.tier).toBe("balanced");
  const input = JSON.parse(request?.prompt ?? "{}") as Found;
  expect(input.mail).toMatchObject({ subject: "Invoice question", from: "Dana", starred: true });
  expect(input.mail.messages).toMatchObject([{ by: "Dana", text: "Is the invoice paid?" }]);
  expect(input.sessions.map((each) => each.id)).toEqual(["s1", "s2"]);
  expect(input.sessions[0]).toEqual({
    id: "s1",
    title: "Plan Tuesday",
    folder: "/home/jimmy/src/plans",
    branch: "plan-tuesday",
    done: ["Booked the room"],
    next: ["Send the agenda"],
    blocked: ["Pick a time"],
    onMails: ["Plans för Tuesday"],
  });
  expect(input.sessions[1]).toMatchObject({ title: "Invoices", onMails: [] });
  // the sessions go by short ids of their own, never the real ones
  expect(request?.prompt).not.toContain("sess-one");
  expect(request?.prompt).not.toContain("attachment");
});

test("only the newest 300 sessions are named", async () => {
  const many = Array.from(
    { length: 305 },
    (_, n): ExtensionSession => ({ id: `x${n}`, title: `Session ${n}`, cwd: "/", state: "idle" }),
  );
  const llm = fakeLlm(finds(""));
  started(llm, { sessions: many });
  await board();
  await extension.action(T1, "find-session");
  await until(() => findAsks(llm).length === 1);
  const input = JSON.parse(findAsks(llm)[0]?.prompt ?? "{}") as Found;
  expect(input.sessions.length).toBe(MOST_SESSIONS);
  expect(input.sessions.at(-1)?.title).toBe("Session 299");
});

const failures: [string, () => LlmAnswer | Promise<LlmAnswer>, string][] = [
  [
    "the reader refused",
    () => refused("not-allowed"),
    "Allow Gmail to use models in Settings, Models",
  ],
  ["no model", () => refused("no-model"), "No model is set up in Settings, Models"],
  ["too many asks", () => refused("capped"), "Too many model calls this hour, try again later"],
  ["a failing model", () => refused("failed"), "Could not look for its session, try again"],
  [
    "a model that throws",
    () => Promise.reject(new Error("boom")),
    "Could not look for its session, try again",
  ],
  ["an answer that is not JSON", () => ok("nothing"), "Could not look for its session, try again"],
  [
    "a session that was not in the list",
    () => ok(JSON.stringify({ session: "s99" })),
    "Could not look for its session, try again",
  ],
  ["no session", () => ok(JSON.stringify({ session: "" })), "No session found for it"],
];

for (const [name, answer, text] of failures) {
  test(`${name}: the mail says so in grey, and nothing is linked`, async () => {
    const llm = fakeLlm((request) =>
      request.system.startsWith("You find") ? answer() : finds("")(request),
    );
    const w = started(llm);
    await board();
    await extension.action(T1, "find-session");
    await until(() => llm.changed.length > 0);
    const after = await mail(T1);
    expect(after?.status).toEqual({ tone: "muted", text });
    expect(ids(after)).toContain("find-session");
    expect(after?.actions?.find((each) => each.id === "find-session")?.disabled).toBeUndefined();
    expect(stateOf(w.kept).links).toEqual({});
  });
}

test("No session found for it stays a minute, then the mail's usual line is back", async () => {
  const llm = fakeLlm(finds(""));
  const made = await bareWorld({ llm, sessions: [ONE, TWO] });
  const clock = fakeClock();
  const finder = createFinder(made.fake.api, {
    world: () => made.mail,
    ask: askQueue(made.fake.api),
    setTimer: clock.setTimer,
  });
  const key = T1;
  finder.start(key);
  await settle();
  expect(finder.status(key)).toEqual({ tone: "muted", text: "No session found for it" });
  expect(llm.changed).toEqual(["mail"]);
  expect(clock.waiting()).toEqual([ANSWER_MS]);
  clock.advance(ANSWER_MS - 1);
  clock.fire();
  expect(finder.status(key)).not.toBeNull();
  clock.advance(1);
  clock.fire();
  expect(finder.status(key)).toBeNull();
  expect(finder.actions(key).map((each) => each.id)).toEqual(["find-session"]);
  expect(llm.changed).toEqual(["mail", "mail"]);
  finder.stop();
});

test("an answer that arrives after stop changes nothing", async () => {
  const gate = deferred<LlmAnswer>();
  const llm = fakeLlm(() => gate.promise);
  const made = await bareWorld({ llm, sessions: [ONE] });
  const finder = createFinder(made.fake.api, {
    world: () => made.mail,
    ask: askQueue(made.fake.api),
  });
  finder.start(T1);
  await settle();
  finder.stop();
  gate.resolve(ok(JSON.stringify({ session: "s1" })));
  await settle();
  expect(finder.status(T1)).toBeNull();
  expect(llm.changed).toEqual([]);
});

test("an answer for a mail that was linked another way is dropped", async () => {
  const gate = deferred<LlmAnswer>();
  const llm = fakeLlm((request) =>
    request.system.startsWith("You find") ? gate.promise : finds("")(request),
  );
  const w = started(llm, { sessions: [{ ...ONE, id: "s1" }, TWO] });
  await board();
  await extension.action(T1, "find-session");
  await until(() => findAsks(llm).length === 1);
  // the session itself links the mail, with its own tool
  expect(await w.call("gmail_link", { thread_id: "t1" })).toContain("linked");
  gate.resolve(ok(JSON.stringify({ session: "s2" })));
  await Bun.sleep(10);
  expect(llm.changed).toEqual([]);
  const after = await mail(T1);
  expect(after?.status?.text ?? "").not.toContain("its session");
  expect(ids(after)).not.toContain("find-session");
  expect(ids(after)).not.toContain("accept-session:sess-two");
});

test("the model is asked one thing at a time: a find while the board is judged waits its turn", async () => {
  const gate = deferred<LlmAnswer>();
  const llm = fakeLlm(finds("Plan Tuesday"));
  const inner = llm.reply;
  llm.reply = async (request) => {
    if (request.system.startsWith("You label")) await gate.promise;
    return await inner(request);
  };
  started(llm);
  await board();
  await until(() => judgeAsks(llm).length === 1);
  await extension.action(T1, "find-session");
  await Bun.sleep(10);
  expect(findAsks(llm)).toEqual([]);
  gate.resolve(ok(""));
  await until(() => findAsks(llm).length === 1);
  await until(() => llm.changed.length > 0);
  expect(llm.maxActive).toBe(1);
  expect((await mail(T1))?.status?.text).toBe("Is “Plan Tuesday” its session?");
});

test("on a prifly that cannot ask a model the row is not there, and its id says to update", async () => {
  const llm = fakeLlm();
  started(llm, { has: { llmAsk: false } });
  expect(ids(await mail(T1))).toEqual(["star", "read", "archive", "link"]);
  await expect(extension.action(T1, "find-session")).rejects.toThrow(
    "This prifly cannot ask a model yet: update it.",
  );
  expect(llm.requests).toEqual([]);
});

test("no log line holds the mail, a session's words or the model's answer", async () => {
  const llm = fakeLlm(finds("Plan Tuesday"));
  const w = started(llm);
  await board();
  await extension.action(T1, "find-session");
  await until(() => llm.changed.length > 0);
  await extension.action(T1, "reject-session:sess-one");
  const text = JSON.stringify(w.fake.logs);
  expect(w.fake.logs.some((each) => each.event === "find_session")).toBe(true);
  for (const secret of [
    "Plan",
    "Tuesday",
    "Invoice",
    "Ada",
    "Bob",
    "Dana",
    "Booked the room",
    "Pick a time",
    "Café",
  ]) {
    expect(text).not.toContain(secret);
  }
});

test("parseFound maps the short id back to the session, none to null and a stranger to undefined", () => {
  const sessions = [ONE, TWO];
  expect(parseFound(JSON.stringify({ session: "s2" }), sessions)).toBe(TWO);
  expect(parseFound(JSON.stringify({ session: "" }), sessions)).toBeNull();
  expect(parseFound(JSON.stringify({ session: "s3" }), sessions)).toBeUndefined();
  expect(parseFound(JSON.stringify({ session: 4 }), sessions)).toBeUndefined();
  expect(parseFound("nope", sessions)).toBeUndefined();
});
