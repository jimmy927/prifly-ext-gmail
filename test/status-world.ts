/**
 * A mail world with no extension around it, a fake clock and the mail a test
 * adds: for the judge and the finder, whose waits would take minutes in real time.
 */

import type { ExtensionSession } from "@prifly/extension-api";
import { MailWorld } from "../mail-world";
import { fakeApi, fakeConnections } from "./fake-api";
import { b64, type FakeGmail, fakeGmail, SELF } from "./fake-gmail";
import { type FakeLlm, prifly } from "./fake-llm";
import { FIRST_ACCOUNT } from "./world";

export const START = Date.parse("2026-12-14T10:00:00+01:00");
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** A clock and timers that run only when the test says so. */
export function fakeClock(start: number = START) {
  let time = start;
  let next = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => time,
    advance: (ms: number) => {
      time += ms;
    },
    setTimer: (run: () => void, ms: number): unknown => {
      timers.set(++next, { at: time + ms, run });
      return next;
    },
    clearTimer: (handle: unknown) => void timers.delete(handle as number),
    /** The timers that have not run or been cleared, by when they are due. */
    waiting: () => [...timers.values()].map((each) => each.at - time),
    /** Runs every timer that is due. */
    fire: () => {
      for (const [id, each] of [...timers]) {
        if (each.at > time) continue;
        timers.delete(id);
        each.run();
      }
    },
  };
}

export type MessageSpec = {
  id: string;
  from: string;
  text: string;
  labels?: string[];
  at?: number;
};

/** One plain-text message, as Gmail would answer it. */
export function message(thread: string, spec: MessageSpec) {
  const at = spec.at ?? START;
  return {
    id: spec.id,
    threadId: thread,
    labelIds: spec.labels ?? ["INBOX"],
    historyId: "100",
    internalDate: String(at),
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "From", value: spec.from },
        { name: "To", value: SELF },
        { name: "Date", value: new Date(at).toUTCString() },
        { name: "Subject", value: "x" },
      ],
      body: { size: spec.text.length, data: b64(spec.text) },
    },
  };
}

/** A mail with this subject, the way the first message of a thread has it. */
export function addMail(
  gmail: FakeGmail,
  thread: string,
  subject: string,
  spec: Omit<MessageSpec, "id">,
): void {
  const first = message(thread, { id: `${thread}-m1`, ...spec });
  first.payload.headers = first.payload.headers.map((each) =>
    each.name === "Subject" ? { ...each, value: subject } : each,
  );
  gmail.change(thread, (messages) => void messages.push(first));
}

/** Another message in the thread, after the ones it has. */
export function reply(gmail: FakeGmail, thread: string, spec: Omit<MessageSpec, "id">): void {
  gmail.change(thread, (messages) => {
    const id = `${thread}-m${messages.length + 1}`;
    messages.push(message(thread, { id, ...spec }));
  });
}

export async function bareWorld(options: {
  llm: FakeLlm;
  sessions?: ExtensionSession[];
  state?: Map<string, string>;
  mailbox?: (gmail: FakeGmail) => void;
  has?: Parameters<typeof prifly>[1];
}) {
  const gmail = fakeGmail();
  options.mailbox?.(gmail);
  const connections = fakeConnections({ accounts: [FIRST_ACCOUNT], provider: gmail.provider });
  const fake = fakeApi({
    connections: connections.connections,
    state: options.state ?? new Map(),
    sessions: options.sessions ?? [],
  });
  prifly(options.llm, options.has)(fake.api);
  const mail = new MailWorld(fake.api);
  await mail.refresh();
  return { gmail, fake, mail, connections };
}

/** Lets what a run does in the background finish. */
export const settle = (): Promise<void> => Bun.sleep(15);
