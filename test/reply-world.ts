/** What the Until reply tests share: a prifly with one session and a fake Gmail. */

import { expect } from "bun:test";
import * as extension from "../index";
import { parseState } from "../mail-state";
import type { FactSession, FakeAccount } from "./fake-api";
import { SELF } from "./fake-gmail";
import { world } from "./world";

export const ID = "sess-one";
export const SUBJECT = "Plans för Tuesday";
export const realNow = Date.now;
/** What to stop after a test: the extension a test started last. */
export const held: { stop: (() => void) | undefined } = { stop: undefined };

export function done(): void {
  Date.now = realNow;
  held.stop?.();
}

export type World = ReturnType<typeof world> & { kept: Map<string, string> };

export const link = (thread: string, account = SELF) => ({
  account,
  thread,
  subject: SUBJECT,
  from: "Bob",
});

/** A prifly with one session linked to `links`; the first look has been taken. */
export async function started(
  options: {
    links?: ReturnType<typeof link>[];
    session?: Partial<FactSession>;
    accounts?: FakeAccount[];
    facts?: boolean;
    state?: boolean;
    unlisted?: boolean;
  } = {},
): Promise<World> {
  const state = new Map<string, string>();
  const links = options.links ?? [link("t1")];
  state.set(
    "mail-board",
    JSON.stringify({ links: links.length === 0 ? {} : { [ID]: links }, openedAt: 0 }),
  );
  const session: FactSession = {
    id: ID,
    title: "Plan Tuesday",
    cwd: "/",
    state: "idle",
    ...options.session,
  };
  const w = world({
    ...(options.state === false ? {} : { state }),
    sessions: [session],
    sessionFacts: options.facts !== false,
    ...(options.accounts === undefined ? {} : { accounts: options.accounts }),
    ...(options.unlisted === true ? { unlisted: new Set([ID]) } : {}),
  });
  held.stop = w.stop;
  if (options.unlisted === true) await look();
  else if (options.state !== false && options.facts !== false)
    await until(() => w.fake.snoozeOptions()[ID] !== undefined);
  return Object.assign(w, { kept: state });
}

export async function until(holds: () => boolean): Promise<void> {
  for (let tries = 0; tries < 400 && !holds(); tries++) await Bun.sleep(5);
  expect(holds()).toBe(true);
}

/** A look at the mail, as the refresh makes it. */
export const look = () => extension.launch("mail", "setup:retry", "");

export const option = (w: World) => w.fake.snoozeOptions()[ID]?.[0];

export const waits = (w: World) => {
  const kept = w.kept.get("mail-board");
  return kept === undefined ? [] : parseState(JSON.parse(kept)).waits;
};

let count = 0;
export type Written = { from: string; labels?: string[]; headers?: Record<string, string> };

/** A message that comes into thread `thread` now. */
export function written(w: World, thread: string, mail: Written): string {
  const id = `new-${++count}`;
  w.gmail.change(thread, (messages) => {
    messages.push({
      id,
      threadId: thread,
      labelIds: mail.labels ?? ["INBOX", "UNREAD"],
      historyId: "99",
      payload: {
        mimeType: "text/plain",
        headers: Object.entries({
          From: mail.from,
          To: SELF,
          Date: new Date(Date.now()).toUTCString(),
          Subject: `Re: ${SUBJECT}`,
          ...mail.headers,
        }).map(([name, value]) => ({ name, value })),
        body: { size: 1, data: "" },
      },
    });
  });
  return id;
}

export const ANNA = "Anna Berg <anna@example.com>";
export const sleeping = async (options: Parameters<typeof started>[0] = {}) => {
  const w = await started(options);
  await extension.snooze("reply", ID);
  return w;
};
