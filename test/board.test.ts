/** The board, the button's glow, the menus, and the links between sessions and mail. */

import { afterEach, expect, test } from "bun:test";
import type { ExtensionSession, LaunchBoard, LaunchChoice } from "@prifly/extension-api";
import * as extension from "../index";
import { mailTime, parseFace } from "../mail-face";
import type { FakeGmail } from "./fake-gmail";
import { FIRST_ACCOUNT, SECOND_ACCOUNT, world } from "./world";

const ONE: ExtensionSession = { id: "sess-one", title: "Plan Tuesday", cwd: "/", state: "idle" };
const TWO: ExtensionSession = { id: "sess-two", title: "Invoices", cwd: "/", state: "idle" };
const T1 = "jimmy@example.com/t1";
const T2 = "jimmy@example.com/t2";
const T3 = "jimmy@example.com/t3";

let stop: (() => void) | undefined;
afterEach(() => stop?.());

const star = (gmail: FakeGmail, thread: string) =>
  gmail.change(thread, (messages) => {
    const last = messages.at(-1);
    if (last !== undefined) last["labelIds"] = [...(last["labelIds"] as string[]), "STARRED"];
  });

function started(options: Parameters<typeof world>[0] = {}) {
  const w = world({ state: new Map(), sessions: [ONE, TWO], ...options });
  stop = w.stop;
  return w;
}

/** Bob's mail again as a later one in t1, on `day` of October, with `labels`. */
const later = (gmail: FakeGmail, id: string, day: number, labels: string[]) =>
  gmail.change("t1", (messages) => {
    const copy = structuredClone(messages[1]);
    messages.push({ ...copy, id, labelIds: labels, internalDate: String(october(day)) });
  });

const october = (day: number): number => Date.parse(`${day} Oct 2026 12:00:00 +0200`);
const shownOn = (day: number): string => `Bob · ${mailTime(october(day))}`;

async function board(query = ""): Promise<LaunchBoard> {
  const got = await extension.choices("mail", query);
  if (Array.isArray(got)) throw new Error(`a list, not a board: ${got[0]?.title}`);
  return got;
}

async function rows(): Promise<LaunchChoice[]> {
  const got = await extension.choices("mail", "");
  if (!Array.isArray(got)) throw new Error("a board, not a list");
  return got;
}

const chips = (w: ReturnType<typeof world>) => w.fake.shown.at(-1)?.bySession ?? {};
const labels = (w: ReturnType<typeof world>, thread: string) =>
  (w.gmail.threads.get(thread) ?? []).map((each) => each["labelIds"]);

async function until(holds: () => boolean): Promise<void> {
  for (let tries = 0; tries < 200 && !holds(); tries++) await Bun.sleep(1);
  expect(holds()).toBe(true);
}

test("unread and starred mail are two columns; a mail that is both is under Starred, with a stripe", async () => {
  started({ mailbox: (gmail) => star(gmail, "t2") });
  const first = await board();
  expect(first.columns.map((each) => each.name)).toEqual(["Unread", "Starred"]);
  expect(first.items.map((each) => [each.key, each.group, each.stripes])).toEqual([
    [T1, "unread", undefined],
    [T2, "starred", undefined],
  ]);
  stop?.();
  started({ mailbox: (gmail) => star(gmail, "t1") });
  expect((await board()).items.map((each) => [each.key, each.group, each.stripes])).toEqual([
    [T1, "starred", ["blue"]],
  ]);
});

test("a card says who wrote last, and how many messages and files there are", async () => {
  started();
  const [card] = (await board()).items;
  expect(card?.title).toBe("Plans för Tuesday");
  expect(card?.detail).toStartWith("Bob · ");
  expect(card?.badges).toEqual({ comments: 2, attachments: 2 });
});

test("a starred card shows the starred message's date, not the later replies'", async () => {
  started({
    mailbox: (gmail) => {
      later(gmail, "m4", 12, ["INBOX", "STARRED"]);
      later(gmail, "m5", 20, ["INBOX"]);
      later(gmail, "m6", 22, ["SENT"]);
    },
  });
  expect((await board()).items[0]?.detail).toBe(shownOn(12));
});

test("of several starred messages the newest one in the inbox gives the date", async () => {
  started({
    mailbox: (gmail) => {
      later(gmail, "m4", 12, ["INBOX", "STARRED"]);
      later(gmail, "m5", 14, ["INBOX", "STARRED"]);
      later(gmail, "m6", 18, ["SENT", "STARRED"]);
      later(gmail, "m7", 20, ["INBOX"]);
    },
  });
  expect((await board()).items[0]?.detail).toBe(shownOn(14));
});

test("with no starred message in the inbox, starredAt is the newest starred one, else at", () => {
  const starredAt = (...rows: [number, string[]][]) => {
    const messages = rows.map(([day, labelIds]) => ({
      id: `m${day}`,
      labelIds,
      internalDate: String(october(day)),
    }));
    return parseFace("t1", { messages }).starredAt;
  };
  expect(starredAt([12, ["STARRED"]], [14, ["STARRED"]], [20, ["INBOX"]])).toBe(october(14));
  expect(starredAt([12, ["INBOX"]], [20, ["SENT"]])).toBe(october(20));
});

test("an unread card with no star shows the last message's date", async () => {
  started({ mailbox: (gmail) => later(gmail, "m4", 20, ["INBOX"]) });
  const [card] = (await board()).items;
  expect([card?.group, card?.detail]).toEqual(["unread", shownOn(20)]);
});

test("starring from the board shows the newest received mail's date before Gmail answers", async () => {
  let during: string | undefined;
  started({
    mailbox: (gmail) => {
      later(gmail, "m4", 12, ["INBOX"]);
      later(gmail, "m5", 20, ["SENT"]);
      const { provider } = gmail;
      gmail.provider = async (request) => {
        if (request.method === "POST") during = (await board()).items[0]?.detail;
        return provider(request);
      };
    },
  });
  await board();
  await extension.action(T1, "star");
  expect(during).toBe(shownOn(12));
});

test("the filter narrows by sender and subject without asking Gmail", async () => {
  const w = started({ mailbox: (gmail) => star(gmail, "t2") });
  await board();
  const before = w.gmail.hits();
  expect((await board("dana invoice")).items.map((each) => each.key)).toEqual([T2]);
  expect((await board("nobody")).items).toEqual([]);
  expect(w.gmail.hits()).toBe(before);
});

test("unread mail lights the button until the board is opened, and newer mail lights it again", async () => {
  const state = new Map<string, string>();
  const w = started({ state });
  await until(() => w.fake.flags.has("mail"));
  expect(w.fake.flags.get("mail")).toEqual({ tone: "info", hint: "1 unread · 0 starred" });
  await board();
  expect(w.fake.flags.get("mail")).toBeNull();
  stop?.();

  const again = started({ state });
  await until(() => again.fake.flags.has("mail"));
  expect(again.fake.flags.get("mail")).toBeNull();
  stop?.();

  const later = started({
    state,
    mailbox: (gmail) =>
      gmail.change("t2", ([mail]) => {
        if (mail === undefined) return;
        mail["labelIds"] = ["INBOX", "UNREAD"];
        mail["internalDate"] = String(Date.now() + 60_000);
      }),
  });
  await until(() => later.fake.flags.has("mail"));
  expect(later.fake.flags.get("mail")?.hint).toBe("2 unread · 0 starred");
});

test("with no account, or an ended grant, the board is the row that signs in", async () => {
  const none = started({ accounts: [] });
  expect((await rows()).map((each) => each.title)).toEqual(["Sign in to Google"]);
  expect(await extension.launch("mail", "setup:sign-in", "")).toEqual({
    prompt: "",
    message: "Signed in to Gmail as google-1@example.com.",
  });
  expect((await board()).columns.length).toBe(2);
  none.stop();

  const w = started();
  await board();
  w.connections.endpoint.revoke(FIRST_ACCOUNT.id);
  await extension.launch("mail", "setup:retry", "");
  const [row] = await rows();
  expect(row?.title).toBe("Sign in to Google again as jimmy@example.com");
  expect(w.fake.flags.get("mail")).toBeNull();
  await extension.launch("mail", row?.key ?? "", "");
  expect((await board()).items.length).toBe(1);
});

test("Gmail failing keeps the mail last read, with a row to try again", async () => {
  const w = started();
  await board();
  Object.assign(w.gmail.throttle, { status: 500, times: 1 });
  await extension.launch("mail", "setup:retry", "");
  const got = await board();
  expect(got.items.length).toBe(1);
  expect(got.actions?.map((each) => each.key)).toEqual(["setup:retry", "setup:add"]);
  await extension.launch("mail", "setup:retry", "");
  expect((await board()).actions?.map((each) => each.key)).toEqual(["setup:add"]);
});

test("a prifly without api.state says to update, and nothing is read or drawn", async () => {
  const w = world();
  stop = w.stop;
  expect((await rows())[0]?.title).toContain("Update prifly");
  expect(w.fake.shown).toEqual([]);
});

test("while the mailbox has not changed a refresh is one request, and then only the changed thread is read", async () => {
  const w = started({ mailbox: (gmail) => star(gmail, "t2") });
  await board();
  const since = async (run: () => Promise<unknown>) => {
    const before = w.connections.requests.length;
    await run();
    return w.connections.requests.slice(before).map((each) => new URL(each.url).pathname);
  };
  const paths = (found: string[]) => found.map((each) => each.replace("/gmail/v1/users/me", ""));
  // A settings change reads again without forcing it; the filter waits for nothing.
  const refresh = async () => {
    await extension.launched("mail", T2, "sess-none");
    await Bun.sleep(5);
  };
  expect(paths(await since(refresh))).toEqual(["/profile"]);
  w.gmail.change("t2", () => undefined);
  expect(paths(await since(refresh))).toEqual(["/profile", "/threads", "/threads", "/threads/t2"]);
});

test("a session started from a mail gets its chip, and the mail is marked as started", async () => {
  const state = new Map<string, string>();
  const w = started({ state });
  await board();
  await extension.launched("mail", T1, ONE.id);
  const [chip] = chips(w)[ONE.id] ?? [];
  expect(chip).toMatchObject({
    key: T1,
    icon: "gmail",
    label: "New: Bob: Plans för Tuesday",
    tone: "info",
    launcher: "mail",
  });
  const [card] = (await board()).items;
  expect(card?.started).toBe(true);
  expect(card?.input?.title).toContain("“Plan Tuesday”");

  const refused = await extension.launch("mail", T1, "");
  expect(refused.prompt).toBe("");
  expect(refused.message).toContain("already a session: “Plan Tuesday”");
  expect((await extension.launch("mail", T1, "again")).prompt).toContain("t1");
  expect((await extension.launch("mail", T1, "", { again: true })).prompt).toContain("t1");
  stop?.();

  // Another start of prifly: the chip is there again, also for a mail in neither column.
  const again = started({
    state,
    mailbox: (gmail) =>
      gmail.change("t1", (messages) => {
        for (const each of messages) each["labelIds"] = ["INBOX"];
      }),
  });
  await until(() => chips(again)[ONE.id] !== undefined);
  expect(chips(again)[ONE.id]?.[0]).toMatchObject({
    label: "Bob: Plans för Tuesday",
    tone: "muted",
  });
});

test("when Gmail cannot be read a chip still says which mail it is", async () => {
  const state = new Map<string, string>();
  started({ state });
  await extension.launched("mail", T1, ONE.id);
  stop?.();
  const w = started({ state, accounts: [] });
  await until(() => chips(w)[ONE.id] !== undefined);
  const [chip] = chips(w)[ONE.id] ?? [];
  expect(chip?.label).toBe("Bob: Plans för Tuesday");
  expect(chip?.actions?.map((each) => each.disabled ?? false)).toEqual([true, true, true, false]);
});

test("a mail is linked to several sessions and a session to several mails, and unlinked one by one", async () => {
  const w = started();
  await board();
  expect(await extension.action(T1, "link", { sessionId: ONE.id })).toBe("Linked to Plan Tuesday.");
  await extension.action(T1, "link", { sessionId: TWO.id });
  await extension.action(T2, "link", { sessionId: ONE.id });
  await extension.action(T2, "link", { sessionId: ONE.id });
  expect(chips(w)[ONE.id]?.map((each) => each.key)).toEqual([T1, T2]);
  expect(chips(w)[TWO.id]?.map((each) => each.key)).toEqual([T1]);
  expect(await extension.action(T1, `unlink:${ONE.id}`)).toBe(
    "Unlinked the mail from Plan Tuesday.",
  );
  expect(chips(w)[ONE.id]?.map((each) => each.key)).toEqual([T2]);
  expect(chips(w)[TWO.id]?.map((each) => each.key)).toEqual([T1]);
  expect(w.writes()).toEqual([]);
});

test("the menu changes Gmail at once, with no card: the star goes on the last message", async () => {
  const w = started();
  await board();
  expect(await extension.action(T1, "star")).toBe("Starred “Plans för Tuesday”.");
  expect(labels(w, "t1")).toEqual([
    ["INBOX", "UNREAD"],
    ["INBOX", "STARRED"],
  ]);
  expect((await board()).items[0]?.group).toBe("starred");
  expect(await extension.action(T1, "read")).toBe("Marked “Plans för Tuesday” as read.");
  const [card] = (await board()).items;
  expect(card?.actions?.map((each) => [each.id, each.disabled ?? false])).toEqual([
    ["unstar", false],
    ["read", true],
    ["archive", false],
    ["link", false],
  ]);
  expect(await extension.action(T1, "archive")).toBe("Archived “Plans för Tuesday”.");
  expect(labels(w, "t1")).toEqual([[], ["STARRED"]]);
  expect((await board()).items).toEqual([]);
  await extension.action(T1, "unstar");
  expect(labels(w, "t1")).toEqual([[], []]);
  expect((await board()).items).toEqual([]);
  expect(w.confirms).toEqual([]);
  expect(w.writes().map((each) => new URL(each.url).pathname.split("/me/")[1])).toEqual([
    "messages/m2/modify",
    "threads/t1/modify",
    "threads/t1/modify",
    "threads/t1/modify",
  ]);
});

test("a menu item Gmail refuses is thrown, for prifly to show", async () => {
  const w = started();
  await board();
  Object.assign(w.gmail.throttle, { status: 500, times: 1 });
  await expect(extension.action(T1, "archive")).rejects.toThrow("Gmail answered 500");
});

test("gmail_link links the calling session with no card, and unlink takes it off", async () => {
  const w = started({ sessions: [{ ...ONE, id: "s1" }] });
  await board();
  expect(await w.call("gmail_link", { thread_id: "t2" })).toBe(
    "This session is linked to “Invoice question” from Dana.",
  );
  expect(chips(w)["s1"]?.map((each) => each.key)).toEqual([T2]);
  expect(await w.call("gmail_link", { thread_id: "nope" })).toContain("404");
  expect(await w.call("gmail_link", { thread_id: "t2", unlink: true })).toContain(
    "no longer linked",
  );
  expect(chips(w)["s1"]).toBeUndefined();
  expect(w.confirms).toEqual([]);
  expect(w.writes()).toEqual([]);
});

test("with two accounts connected, the board offers the other one, and picking it switches the board", async () => {
  started({ accounts: [FIRST_ACCOUNT, SECOND_ACCOUNT] });
  const first = await board();
  const titles = (first.actions ?? []).map((each) => each.title);
  expect(titles).toEqual(["Show second@example.com instead", "Add another Google account"]);
  await extension.launch("mail", "setup:use:second@example.com", "");
  const after = await board();
  expect((after.actions ?? []).map((each) => each.key)).toEqual([
    `setup:use:${FIRST_ACCOUNT.account}`,
    "setup:add",
  ]);
});

test("the same account connected twice is one row on the board", async () => {
  started({ accounts: [FIRST_ACCOUNT, SECOND_ACCOUNT, { ...SECOND_ACCOUNT, id: "g-3" }] });
  const rows = ((await board()).actions ?? []).filter((each) => each.key.startsWith("setup:use:"));
  expect(rows.map((each) => each.key)).toEqual(["setup:use:second@example.com"]);
  expect(rows[0]?.detail).toContain("2 connections");
});

/** Puts these labels on the messages of t1, oldest first. */
const relabelT1 = (gmail: FakeGmail, ...each: string[][]) =>
  gmail.change("t1", (messages) => {
    for (const [at, message] of messages.entries()) message["labelIds"] = each[at];
  });

const placed = async () => (await board()).items.map((each) => [each.key, each.group]);

test("Starred leaves out a thread whose only star is on a sent mail, and archived starred mail", async () => {
  started({
    mailbox: (gmail) => {
      relabelT1(gmail, ["INBOX"], ["SENT", "STARRED"]);
      gmail.change("t2", ([mail]) => {
        if (mail !== undefined) mail["labelIds"] = ["STARRED"];
      });
    },
  });
  expect(await placed()).toEqual([]);
});

/** Gmail refuses every write from here on; `during` runs while the first one is still unanswered. */
function refuseWrites(w: ReturnType<typeof world>, during: () => Promise<void>): void {
  const api = w.connections.connections;
  const read = api.fetch.bind(api);
  api.fetch = async (id, request, options) => {
    if (typeof request === "string" || request.method === "GET") return read(id, request, options);
    await during();
    return new Response("no", { status: 500 });
  };
}

test("archiving a starred card takes it off at once, and a refusal from Gmail brings it back", async () => {
  const w = started({ mailbox: (gmail) => star(gmail, "t2") });
  await board();
  const before = await placed();
  let during: unknown;
  refuseWrites(w, async () => {
    during = await placed();
  });
  await expect(extension.action(T2, "archive")).rejects.toThrow("Gmail answered 500");
  expect(during).toEqual([[T1, "unread"]]);
  expect(await placed()).toEqual(before);
  expect(before).toEqual([
    [T1, "unread"],
    [T2, "starred"],
  ]);
});

test("marking read neither adds a thread starred on a sent mail nor moves a starred card up", async () => {
  const w = started({
    mailbox: (gmail) => {
      relabelT1(gmail, ["INBOX", "UNREAD"], ["SENT", "STARRED"]);
      gmail.change("t2", ([mail]) => {
        if (mail !== undefined) mail["labelIds"] = ["INBOX", "UNREAD", "STARRED"];
      });
      gmail.threads.set("t3", [
        { ...structuredClone(gmail.threads.get("t2")?.[0]), id: "m4", threadId: "t3" },
      ]);
    },
  });
  const order = await placed();
  expect(order).toEqual([
    [T1, "unread"],
    [T2, "starred"],
    [T3, "starred"],
  ]);
  // Looked at while the write is unanswered, so that no refresh has corrected the board.
  const seen: unknown[] = [];
  refuseWrites(w, async () => {
    seen.push(await placed());
  });
  await expect(extension.action(T1, "read")).rejects.toThrow("Gmail answered 500");
  await expect(extension.action(T3, "read")).rejects.toThrow("Gmail answered 500");
  expect(seen).toEqual([
    [
      [T2, "starred"],
      [T3, "starred"],
    ],
    order,
  ]);
});

test("a star goes on the newest mail the reader did not send, and the card stays after a refresh", async () => {
  const w = started({ mailbox: (gmail) => relabelT1(gmail, ["INBOX"], ["SENT"]) });
  await board();
  await extension.action(T1, "star");
  expect(labels(w, "t1")).toEqual([["INBOX", "STARRED"], ["SENT"]]);
  await extension.launch("mail", "setup:retry", "");
  expect(await placed()).toContainEqual([T1, "starred"]);
});
