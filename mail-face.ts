/**
 * A thread as the board and a session's chip show it: who, what, when, and
 * whether it is unread or starred. Read with a `fields` mask, so the labels
 * and attachment names come without any mail body.
 */

import type { GmailClient, GmailResult } from "./gmail";
import { isRecord, list, type Part, parseMessage, str } from "./gmail-types";
import { kindOf, type MailKind } from "./mail-kind";
import { headerValue, parseAddresses } from "./mime";

/**
 * One message of a thread, as far as waiting for a reply needs it: who wrote
 * it, when, and what kind it is. Drafts and trashed messages are not in the list.
 */
export type MailNote = {
  id: string;
  /** When it came, in epoch ms. */
  at: number;
  /** The sender's address as written, lower case. */
  address: string;
  /** The sender's name, else the address. */
  name: string;
  /** Gmail's SENT label: the reader's own message. */
  sent: boolean;
  kind: MailKind;
};

export type MailFace = {
  thread: string;
  /** Changes whenever anything in the thread does, its labels included. */
  historyId: string;
  subject: string;
  /** Who wrote last, the reader's own answers apart: a name, else the address. */
  from: string;
  /** When the last message came, in epoch ms. */
  at: number;
  /**
   * The date the Starred column shows: the newest starred message still in the
   * inbox, else the newest starred one, else `at`.
   */
  starredAt: number;
  messages: number;
  files: number;
  unread: boolean;
  starred: boolean;
  inbox: boolean;
  /** The last message's id: what a star goes on when every message is the reader's own. */
  last: string;
  /** Every message but drafts and trashed ones, oldest first. */
  notes: MailNote[];
};

/** A thread in a search: enough to see whether the face in hand is still right. */
export type MailRef = { thread: string; historyId: string };

/** `parts` nested as deep as a forwarded mail with files goes. */
const PARTS = "parts(filename,parts(filename,parts(filename,parts(filename))))";
const FIELDS = `id,historyId,messages(id,labelIds,internalDate,payload(filename,headers,${PARTS}))`;

const FACES_AT_ONCE = 10;

export async function getJson(client: GmailClient, path: string): Promise<GmailResult<unknown>> {
  const got = await client.request("GET", path);
  if (!got.ok) return got;
  // A `fields` mask that leaves nothing, such as no unread mail, is answered with an empty body.
  return { ok: true, value: got.value === "" ? {} : (JSON.parse(got.value) as unknown) };
}

/** The threads a Gmail query finds, newest first. */
export async function mailRefs(
  client: GmailClient,
  q: string,
  max: number,
): Promise<GmailResult<MailRef[]>> {
  const query = new URLSearchParams({
    q,
    maxResults: String(max),
    fields: "threads(id,historyId)",
  });
  const got = await getJson(client, `/threads?${query}`);
  if (!got.ok) return got;
  const rows = list(isRecord(got.value) ? got.value["threads"] : undefined).filter(isRecord);
  const refs = rows.map((row) => ({ thread: str(row["id"]), historyId: str(row["historyId"]) }));
  return { ok: true, value: refs.filter((ref) => ref.thread !== "") };
}

const unseen = (label: string): boolean => label === "DRAFT" || label === "TRASH";

const fileNames = (part: Part): string[] => [
  ...(part.filename === "" ? [] : [part.filename]),
  ...part.parts.flatMap(fileNames),
];

type Read = ReturnType<typeof parseMessage> & { at: number };

function noteOf(message: Read): MailNote {
  const from = headerValue(message.payload.headers, "From");
  const [box] = parseAddresses(from);
  const address = (box?.address ?? "").toLowerCase();
  const name = box?.name || box?.address || from;
  return {
    id: message.id,
    at: message.at,
    address,
    name,
    sent: message.labelIds.includes("SENT"),
    kind: kindOf(message.payload.headers, address, box?.name ?? ""),
  };
}

/** The face of a thread as Gmail answers it. A draft or a trashed message is not counted. */
export function parseFace(thread: string, value: unknown): MailFace {
  const data = isRecord(value) ? value : {};
  const all = list(data["messages"]).map((raw) => ({
    ...parseMessage(raw),
    at: Number(isRecord(raw) ? raw["internalDate"] : 0) || 0,
  }));
  const shown = all.filter(
    (each) => !each.labelIds.includes("DRAFT") && !each.labelIds.includes("TRASH"),
  );
  const messages = shown.length > 0 ? shown : all;
  const last = messages.at(-1);
  const writer = messages.findLast((each) => !each.labelIds.includes("SENT")) ?? last;
  const header = (message: typeof last, name: string) =>
    message === undefined ? "" : headerValue(message.payload.headers, name);
  const from = header(writer, "From");
  const [box] = parseAddresses(from);
  const has = (label: string) => messages.some((each) => each.labelIds.includes(label));
  const stars = messages.filter((each) => each.labelIds.includes("STARRED"));
  const starred = stars.findLast((each) => each.labelIds.includes("INBOX")) ?? stars.at(-1);
  return {
    thread,
    historyId: str(data["historyId"]),
    subject: header(messages[0], "Subject").trim() || "(no subject)",
    from: box?.name || box?.address || from,
    at: last?.at ?? 0,
    starredAt: starred?.at ?? last?.at ?? 0,
    messages: messages.length,
    files: messages.reduce((sum, each) => sum + fileNames(each.payload).length, 0),
    unread: has("UNREAD"),
    starred: has("STARRED"),
    inbox: has("INBOX"),
    last: last?.id ?? "",
    notes: all.filter((each) => !each.labelIds.some(unseen)).map(noteOf),
  };
}

export async function mailFace(
  client: GmailClient,
  thread: string,
): Promise<GmailResult<MailFace>> {
  const query = new URLSearchParams({ format: "full", fields: FIELDS });
  const got = await getJson(client, `/threads/${encodeURIComponent(thread)}?${query}`);
  return got.ok ? { ok: true, value: parseFace(thread, got.value) } : got;
}

/**
 * The faces of `threads`, a few at a time. One that is gone (404) is left
 * out; any other failure is the answer.
 */
export async function mailFaces(
  client: GmailClient,
  threads: string[],
): Promise<GmailResult<MailFace[]>> {
  const faces: MailFace[] = [];
  for (let at = 0; at < threads.length; at += FACES_AT_ONCE) {
    const chunk = threads.slice(at, at + FACES_AT_ONCE);
    for (const got of await Promise.all(chunk.map((thread) => mailFace(client, thread)))) {
      if (got.ok) faces.push(got.value);
      else if (got.kind !== "http" || got.status !== 404) return got;
    }
  }
  return { ok: true, value: faces };
}

/** The thread in Gmail's own window, under the right account when several are signed in. */
export function mailUrl(account: string, thread: string): string {
  return `https://mail.google.com/mail/?authuser=${encodeURIComponent(account)}#all/${thread}`;
}

export function short(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** "09:43" today, "Yesterday", "11 Dec", and with the year when it is another one. */
export function mailTime(at: number, now: number = Date.now()): string {
  const then = new Date(at);
  const today = new Date(now);
  if (then.toDateString() === today.toDateString()) {
    const two = (value: number) => String(value).padStart(2, "0");
    return `${two(then.getHours())}:${two(then.getMinutes())}`;
  }
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (then.toDateString() === yesterday.toDateString()) return "Yesterday";
  const day = `${then.getDate()} ${then.toLocaleString("en", { month: "short" })}`;
  return then.getFullYear() === today.getFullYear() ? day : `${day} ${then.getFullYear()}`;
}
