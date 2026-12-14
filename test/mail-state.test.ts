/** What the board remembers: the links, who was said no to, and a document from another version. */

import { expect, test } from "bun:test";
import {
  addLink,
  changeState,
  isUnlinked,
  type MailState,
  parseState,
  rejectSession,
  removeLink,
} from "../mail-state";
import { fakeApi } from "./fake-api";

const LINK = { account: "Jimmy@Example.com", thread: "t1", subject: "Plans", from: "Ada" };
const MAIL = { account: "jimmy@example.com", thread: "t1" };

const empty = (): MailState => parseState({});

/** What this version keeps of a state; a later version may keep more beside it. */
const mine = (state: MailState) => ({
  links: state.links,
  unlinked: state.unlinked,
  openedAt: state.openedAt,
});

test("a stored document from before `unlinked` reads, with none", () => {
  const old = { links: { s1: [LINK] }, openedAt: 5 };
  expect(mine(parseState(old))).toEqual({ links: { s1: [LINK] }, unlinked: {}, openedAt: 5 });
  expect(mine(parseState(null))).toEqual({ links: {}, unlinked: {}, openedAt: 0 });
  expect(parseState({ unlinked: { s1: [3, "", "a/b"], s2: "x", s3: [] } }).unlinked).toEqual({
    s1: ["a/b"],
  });
});

test("a document with fields it does not know keeps its links", () => {
  const newer = {
    links: { s1: [LINK] },
    openedAt: 7,
    unlinked: { s1: ["x/y"] },
    later: [{ session: "s1" }],
    future: 1,
  };
  expect(mine(parseState(newer))).toEqual({
    links: { s1: [LINK] },
    unlinked: { s1: ["x/y"] },
    openedAt: 7,
  });
});

test("a change keeps the fields it does not know, and the other links", async () => {
  const kept = new Map([
    [
      "mail-board",
      JSON.stringify({ links: {}, openedAt: 1, later: [{ session: "s9" }], future: { a: 1 } }),
    ],
  ]);
  const { api } = fakeApi({ state: kept });
  await changeState(api, (state) => addLink(state, "s1", LINK));
  const stored = JSON.parse(kept.get("mail-board") ?? "{}");
  expect(stored.later).toEqual([{ session: "s9" }]);
  expect(stored.future).toEqual({ a: 1 });
  expect(stored.links.s1).toEqual([LINK]);
  expect(stored.unlinked).toEqual({});
  expect(stored.openedAt).toBe(1);
});

test("taking a mail off a session by hand remembers it, whichever way the account is spelt", () => {
  const state = empty();
  addLink(state, "s1", LINK);
  expect(isUnlinked(state, "s1", MAIL)).toBe(false);
  removeLink(state, "s1", MAIL);
  expect(state.links).toEqual({});
  expect(isUnlinked(state, "s1", MAIL)).toBe(true);
  expect(isUnlinked(state, "s1", { account: "JIMMY@example.com", thread: "t1" })).toBe(true);
  expect(isUnlinked(state, "s2", MAIL)).toBe(false);
  expect(isUnlinked(state, "s1", { ...MAIL, thread: "t2" })).toBe(false);
});

test("a rejected session is remembered once, and linking the pair clears it", () => {
  const state = empty();
  rejectSession(state, "s1", MAIL);
  rejectSession(state, "s1", MAIL);
  expect(state.unlinked).toEqual({ s1: ["jimmy@example.com/t1"] });
  rejectSession(state, "s1", { ...MAIL, thread: "t2" });
  addLink(state, "s1", LINK);
  expect(state.unlinked).toEqual({ s1: ["jimmy@example.com/t2"] });
  expect(state.links["s1"]).toEqual([LINK]);
});
