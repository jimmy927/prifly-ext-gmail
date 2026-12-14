/** A judge on a fake clock over a mailbox of two mails, for the judge's tests. */

import type { ExtensionSession } from "@prifly/extension-api";
import { askQueue } from "../ask-queue";
import { createJudge, type Judge } from "../judge";
import { mailKey } from "../mail-state";
import { type FakeGmail, SELF } from "./fake-gmail";
import { bySubject, fakeLlm } from "./fake-llm";
import { bareWorld, fakeClock, settle } from "./status-world";

export const ONE: ExtensionSession = {
  id: "sess-one",
  title: "Plan Tuesday",
  cwd: "/",
  state: "idle",
};
export const T1 = mailKey(SELF, "t1");
export const T2 = mailKey(SELF, "t2");

export const stars = (gmail: FakeGmail, thread: string) =>
  gmail.change(thread, (messages) => {
    const last = messages.at(-1);
    if (last !== undefined) last["labelIds"] = [...(last["labelIds"] as string[]), "STARRED"];
  });

/** The seeded mailbox with Dana's mail starred too, so that both are on the board. */
export const both = (gmail: FakeGmail) => stars(gmail, "t2");

export type Parts = Awaited<ReturnType<typeof bareWorld>> & {
  judge: Judge;
  clock: ReturnType<typeof fakeClock>;
  llm: ReturnType<typeof fakeLlm>;
};

let judges: Judge[] = [];

/** A judge a test made itself, to be stopped with the others. */
export const keepJudge = (judge: Judge): void => void judges.push(judge);

/** Stops the judges a test made; every test file that uses `start` runs it after each test. */
export function stopJudges(): void {
  for (const each of judges) each.stop();
  judges = [];
}

export async function start(
  options: {
    reply?: Parameters<typeof fakeLlm>[0];
    sessions?: ExtensionSession[];
    state?: Map<string, string>;
    mailbox?: (gmail: FakeGmail) => void;
    links?: Record<string, { account: string; thread: string; subject: string; from: string }[]>;
  } = {},
): Promise<Parts> {
  const llm = fakeLlm(options.reply ?? bySubject({}));
  const state = options.state ?? new Map<string, string>();
  if (options.links !== undefined) {
    state.set("mail-board", JSON.stringify({ links: options.links, openedAt: 0 }));
  }
  const made = await bareWorld({
    llm,
    state,
    ...(options.sessions === undefined ? {} : { sessions: options.sessions }),
    mailbox: options.mailbox ?? both,
  });
  const clock = fakeClock();
  const judge = createJudge(made.fake.api, {
    world: () => made.mail,
    ask: askQueue(made.fake.api),
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  judges.push(judge);
  await settle();
  return { ...made, judge, clock, llm };
}

/** Asks the judge to look, and waits for what it starts. */
export async function consider(parts: Parts): Promise<void> {
  parts.judge.consider();
  await settle();
}

export const logs = (parts: Parts, event: string) =>
  parts.fake.logs.filter((each) => each.event === event).map((each) => each.fields);
