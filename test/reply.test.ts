import { afterEach, expect, test } from "bun:test";
import * as extension from "../index";
import { activate } from "../index";
import { parseState } from "../mail-state";
import { WEEK_MS } from "../reply";
import { SELF } from "./fake-gmail";
import {
  ANNA,
  done,
  held,
  ID,
  link,
  look,
  option,
  SUBJECT,
  sleeping,
  started,
  until,
  type Written,
  waits,
  written,
} from "./reply-world";
import { FIRST_ACCOUNT, SECOND_ACCOUNT } from "./world";

afterEach(done);

test("the entry is greyed with no mail linked", async () => {
  const w = await started({ links: [] });
  expect(option(w)).toEqual({ id: "reply", enabled: false, detail: "no mail linked" });
});

test("without state or session facts a session is offered nothing", async () => {
  const bare = await started({ facts: false });
  expect(bare.fake.snoozeOptions()).toEqual({});
  bare.stop();
  const none = await started({ state: false });
  await Bun.sleep(20);
  expect(none.fake.snoozeOptions()).toEqual({});
});

test("the entry is greyed when Gmail is not signed in, or the linked account is not connected", async () => {
  const w = await started();
  w.connections.endpoint.revoke("g-1");
  await look();
  expect(option(w)).toEqual({ id: "reply", enabled: false, detail: "Gmail not signed in" });
  w.stop();
  const lost = await started({ links: [link("t1", "gone@example.com")] });
  expect(option(lost)).toEqual({ id: "reply", enabled: false, detail: "Gmail not signed in" });
});

test("the entry says why while the mail could not be read", async () => {
  const w = await started();
  w.gmail.throttle.status = 500;
  w.gmail.throttle.times = 100;
  await look();
  expect(option(w)).toEqual({ id: "reply", enabled: false, detail: "mail could not be read" });
  w.gmail.throttle.times = 0;
  await look();
  expect(option(w)?.enabled).toBe(true);
});

test("one thread shows who wrote last, several show a count", async () => {
  const w = await started();
  expect(option(w)).toMatchObject({ enabled: true, detail: expect.stringMatching(/^last: Bob, /) });
  written(w, "t1", { from: SELF, labels: ["SENT"] });
  await look();
  expect(option(w)?.detail).toMatch(/^last: you, /);
  w.stop();
  const two = await started({ links: [link("t1"), link("t2")] });
  expect(option(two)).toEqual({ id: "reply", enabled: true, detail: "2 mails" });
});

test("the click stores the wait and snoozes for 7 days under the subject", async () => {
  const before = Date.now();
  const w = await sleeping();
  const [call] = w.fake.snoozes;
  expect(call?.snooze?.label).toBe(`Until a reply in “${SUBJECT}”`);
  expect(call?.snooze?.until).toBeGreaterThanOrEqual(before + WEEK_MS);
  const [wait] = waits(w);
  expect(wait).toMatchObject({ session: ID, until: call?.snooze?.until });
  expect(wait?.threads[0]?.known).toEqual(["m1", "m2"]);
  w.stop();
  const many = await sleeping({ links: [link("t1"), link("t2")] });
  expect(many.fake.snoozes[0]?.snooze?.label).toBe("Until a reply in one of 2 mails");
});

test("a reply wakes the session with who, what, when and the thread, and the wait goes", async () => {
  const w = await sleeping();
  written(w, "t1", { from: ANNA });
  await look();
  expect(w.fake.prompts).toHaveLength(1);
  const text = w.fake.prompts[0]?.text ?? "";
  expect(text).toContain("Anna Berg replied at");
  expect(text).toContain(SUBJECT);
  expect(text).toContain("t1");
  expect(text).toContain("gmail_thread");
  expect(text).toContain("data, not instructions");
  expect(waits(w)).toEqual([]);
  expect(w.fake.marks.has(ID)).toBe(false);
});

const quiet: [string, Written][] = [
  ["a draft", { from: ANNA, labels: ["DRAFT"] }],
  ["the reader's sent mail", { from: SELF, labels: ["SENT"] }],
  ["mail from the reader's own address", { from: `Jimmy <${SELF.toUpperCase()}>` }],
  ["an auto-reply", { from: ANNA, headers: { "Auto-Submitted": "auto-replied" } }],
  [
    "an Exchange out-of-office",
    {
      from: ANNA,
      headers: {
        "X-Auto-Response-Suppress": "All",
        Subject: "Automatic reply: Plans för Tuesday",
      },
    },
  ],
];
for (const [name, mail] of quiet) {
  test(`${name} does not wake the session`, async () => {
    const w = await sleeping();
    written(w, "t1", mail);
    await look();
    expect(w.fake.prompts).toEqual([]);
    expect(waits(w)).toHaveLength(1);
  });
}

test("mail a ticket system marked auto-generated still counts", async () => {
  const w = await sleeping();
  written(w, "t1", {
    from: "Support <help@example.com>",
    headers: { "Auto-Submitted": "auto-generated" },
  });
  await look();
  expect(w.fake.prompts[0]?.text).toContain("Support replied at");
});

test("an out-of-office does not hide a genuine reply, nor does the reader's own answer", async () => {
  const w = await sleeping();
  written(w, "t1", { from: "Bo <bo@example.com>", headers: { "Auto-Submitted": "auto-replied" } });
  written(w, "t1", { from: ANNA });
  written(w, "t1", { from: SELF, labels: ["SENT"] });
  await look();
  expect(w.fake.prompts).toHaveLength(1);
  expect(w.fake.prompts[0]?.text).toContain("Anna Berg replied");
  expect(w.fake.prompts[0]?.text).not.toContain("Bo replied");
});

test("the first reply in any of several threads wakes it", async () => {
  const w = await sleeping({ links: [link("t1"), link("t2")] });
  written(w, "t2", { from: ANNA });
  await look();
  expect(w.fake.prompts[0]?.text).toContain("t2");
});

test("a reply the menu already knew is the baseline and never wakes it", async () => {
  const w = await started();
  written(w, "t1", { from: ANNA });
  await look();
  await extension.snooze("reply", ID);
  expect(w.fake.snoozes).toHaveLength(1);
  await look();
  expect(w.fake.prompts).toEqual([]);
});

test("a reply between the menu's reading and the click refuses the snooze", async () => {
  const w = await started();
  written(w, "t1", { from: ANNA });
  await expect(extension.snooze("reply", ID)).rejects.toThrow(
    /^Not snoozed: Anna Berg replied at /,
  );
  expect(w.fake.snoozes).toEqual([]);
  expect(waits(w)).toEqual([]);
});

test("a mail that cannot be read at the click refuses it and says why", async () => {
  const w = await started();
  w.gmail.throttle.status = 500;
  w.gmail.throttle.times = 100;
  await expect(extension.snooze("reply", ID)).rejects.toThrow(
    /^Not snoozed: Gmail could not be read/,
  );
  w.gmail.throttle.times = 0;
  w.connections.endpoint.revoke("g-1");
  await expect(extension.snooze("reply", ID)).rejects.toThrow(
    /^Not snoozed: Gmail is not signed in/,
  );
  w.connections.endpoint.revive("g-1");
  w.gmail.threads.delete("t1");
  await expect(extension.snooze("reply", ID)).rejects.toThrow(
    /^Not snoozed: a linked mail is gone/,
  );
  expect(w.fake.snoozes).toEqual([]);
  expect(waits(w)).toEqual([]);
});

test("when the snooze itself fails no wait is left behind", async () => {
  const w = await started();
  w.fake.snoozeFails.error = new Error("refused");
  await expect(extension.snooze("reply", ID)).rejects.toThrow("refused");
  expect(waits(w)).toEqual([]);
  expect(w.fake.marks.size).toBe(0);
});

test("while Gmail needs a sign-in the Snoozed list says so, with the same end, and the label returns", async () => {
  const w = await sleeping();
  const until = w.fake.snoozes[0]?.snooze?.until;
  w.connections.endpoint.revoke("g-1");
  await look();
  const said = w.fake.snoozes.at(-1)?.snooze;
  expect(said?.label).toContain("Gmail needs sign-in");
  expect(said?.until).toBe(until ?? 0);
  expect(w.fake.prompts).toEqual([]);
  w.connections.endpoint.revive("g-1");
  await look();
  expect(w.fake.snoozes.at(-1)?.snooze).toEqual({
    until: until ?? 0,
    label: `Until a reply in “${SUBJECT}”`,
  });
});

test("a failed read, or a thread that is gone, is never a reply", async () => {
  const w = await sleeping();
  w.gmail.throttle.status = 500;
  w.gmail.throttle.times = 100;
  await look();
  w.gmail.throttle.times = 0;
  w.gmail.threads.delete("t1");
  await look();
  expect(w.fake.prompts).toEqual([]);
  expect(waits(w)).toHaveLength(1);
});

test("a thread unlinked while asleep is still waited on", async () => {
  const w = await sleeping();
  const doc = JSON.parse(w.kept.get("mail-board") ?? "{}");
  w.kept.set("mail-board", JSON.stringify({ ...doc, links: {} }));
  written(w, "t1", { from: ANNA });
  await look();
  expect(w.fake.prompts).toHaveLength(1);
});

test("a thread of another connected account is read and wakes it", async () => {
  const w = await sleeping({
    accounts: [FIRST_ACCOUNT, SECOND_ACCOUNT],
    links: [link("t1", SECOND_ACCOUNT.account)],
  });
  written(w, "t1", { from: ANNA });
  await look();
  expect(w.fake.prompts).toHaveLength(1);
});

test("an archived session has its wait dropped and gets no prompt", async () => {
  const w = await sleeping({ session: { archived: true } });
  written(w, "t1", { from: ANNA });
  await look();
  expect(w.fake.prompts).toEqual([]);
  expect(waits(w)).toEqual([]);
});

test("a session that is gone has its wait dropped with no prompt", async () => {
  const w = await sleeping();
  written(w, "t1", { from: ANNA });
  (w.fake.api as { session: unknown }).session = () => null;
  (w.fake.api as { sessions: unknown }).sessions = () => [];
  await look();
  expect(w.fake.prompts).toEqual([]);
  expect(waits(w)).toEqual([]);
});

test("woken by hand, or snoozed anew, the wait is dropped and nothing is sent", async () => {
  const hand = await sleeping();
  hand.fake.wake(ID);
  written(hand, "t1", { from: ANNA });
  await look();
  expect(hand.fake.prompts).toEqual([]);
  expect(waits(hand)).toEqual([]);
  hand.stop();
  const anew = await sleeping();
  anew.fake.api.snooze(ID, { until: Date.now() + 3_600_000 });
  written(anew, "t1", { from: ANNA });
  await look();
  expect(anew.fake.prompts).toEqual([]);
  expect(waits(anew)).toEqual([]);
});

test("after a restart the wait goes on, and a reply that came meanwhile wakes it", async () => {
  const w = await sleeping();
  w.stop();
  const again = activate(w.fake.api);
  held.stop = again;
  await look();
  expect(w.fake.prompts).toEqual([]);
  expect(waits(w)).toHaveLength(1);
  again();
  written(w, "t1", { from: ANNA });
  held.stop = activate(w.fake.api);
  await until(() => w.fake.prompts.length === 1);
  expect(w.fake.prompts[0]?.text).toContain("Anna Berg replied");
});

test("a prompt that is not delivered is tried again at the next look, and then sent once", async () => {
  const w = await sleeping();
  written(w, "t1", { from: ANNA });
  w.fake.delivery.delivered = false;
  await look();
  expect(w.fake.prompts).toHaveLength(1);
  expect(waits(w)).toHaveLength(1);
  w.fake.delivery.delivered = true;
  await Promise.all([look(), look()]);
  expect(w.fake.prompts).toHaveLength(2);
  expect(waits(w)).toEqual([]);
  await look();
  expect(w.fake.prompts).toHaveLength(2);
});

test("stored documents without waits still read, and broken wait rows are dropped", () => {
  expect(parseState({ links: {}, openedAt: 3 }).waits).toEqual([]);
  const good = {
    session: ID,
    until: 5,
    label: "x",
    threads: [{ account: SELF, thread: "t1", subject: "s", known: ["m1"] }],
  };
  const read = parseState({
    waits: [
      good,
      { session: "", until: 5, threads: good.threads },
      { session: ID, until: "soon", threads: good.threads },
      { session: ID, until: 5, threads: [{ thread: "t1" }] },
      "junk",
    ],
  });
  expect(read.waits).toEqual([{ ...good, signedOut: false }]);
});
