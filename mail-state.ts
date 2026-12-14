/**
 * What the board remembers between runs, in prifly's database (`api.state`):
 * which mail each session is about, and when the reader last opened the board.
 */

import type { ExtensionApi, ExtensionSession } from "@prifly/extension-api";
import { isRecord, list, str } from "./gmail-types";

/**
 * A mail a session is linked to. The subject and sender are kept with it, so
 * its chip can be drawn before Gmail has answered, or when it cannot.
 */
export type MailLink = { account: string; thread: string; subject: string; from: string };

/** A thread a session waits for a reply in, with the messages that were there when it began. */
export type WaitThread = { account: string; thread: string; subject: string; known: string[] };

/**
 * A session snoozed until somebody replies in its mail. `until` is the end of
 * the snooze it set (epoch ms) and `label` the words it gave it; `signedOut`
 * says the label is now the one that tells Gmail needs a sign-in.
 */
export type Wait = {
  session: string;
  until: number;
  label: string;
  signedOut: boolean;
  threads: WaitThread[];
};

export type MailState = {
  /** By session id: its mails, oldest link first. */
  links: Record<string, MailLink[]>;
  /**
   * By session id: the mails (as `mailKey`, the account in lower case) that
   * session is not to be suggested for again, because the reader said no to
   * it or unlinked the pair by hand. Linking the pair again clears it. Absent
   * only in a state that was never read from a stored document.
   */
  unlinked?: Record<string, string[]>;
  /** When the board was last opened, in epoch ms: unread mail after it lights the button. */
  openedAt: number;
  /** The sessions asleep until a reply. */
  waits: Wait[];
};

const DOC = "mail-board";

/** A mail's key on the board and on a chip: its account and thread. */
export const mailKey = (account: string, thread: string): string => `${account}/${thread}`;

export function parseKey(key: string): { account: string; thread: string } {
  const at = key.lastIndexOf("/");
  return { account: key.slice(0, Math.max(0, at)), thread: key.slice(at + 1) };
}

function parseWait(value: unknown): Wait | null {
  const raw = isRecord(value) ? value : {};
  const threads = list(raw["threads"])
    .filter(isRecord)
    .map((each) => ({
      account: str(each["account"]),
      thread: str(each["thread"]),
      subject: str(each["subject"]),
      known: list(each["known"])
        .map(str)
        .filter((id) => id !== ""),
    }))
    .filter((each) => each.account !== "" && each.thread !== "");
  const until = raw["until"];
  const session = str(raw["session"]);
  if (session === "" || threads.length === 0) return null;
  if (typeof until !== "number" || !Number.isFinite(until)) return null;
  return {
    session,
    until,
    label: str(raw["label"]),
    signedOut: raw["signedOut"] === true,
    threads,
  };
}

/** The state a stored document holds; what is missing or does not read is empty. */
export const parseState = (value: unknown): MailState => ({
  ...parseLinks(value),
  unlinked: parseUnlinked(value),
});

/** What a document holds of the links and the board's opening; `unlinked` is read apart. */
function parseLinks(value: unknown): Omit<MailState, "unlinked"> {
  const raw = isRecord(value) ? value : {};
  const links: MailState["links"] = {};
  for (const [session, given] of Object.entries(isRecord(raw["links"]) ? raw["links"] : {})) {
    const mails = list(given)
      .filter(isRecord)
      .map((each) => ({
        account: str(each["account"]),
        thread: str(each["thread"]),
        subject: str(each["subject"]),
        from: str(each["from"]),
      }))
      .filter((each) => each.account !== "" && each.thread !== "");
    if (mails.length > 0) links[session] = mails;
  }
  const openedAt = raw["openedAt"];
  const waits = list(raw["waits"]).flatMap((each) => parseWait(each) ?? []);
  return { links, openedAt: typeof openedAt === "number" ? openedAt : 0, waits };
}

/** The pairs a stored document says were refused; a document from before this field has none. */
function parseUnlinked(value: unknown): Record<string, string[]> {
  const raw = isRecord(value) && isRecord(value["unlinked"]) ? value["unlinked"] : {};
  const out: Record<string, string[]> = {};
  for (const [session, given] of Object.entries(raw)) {
    const keys = [
      ...new Set(
        list(given)
          .map(str)
          .filter((key) => key !== ""),
      ),
    ];
    if (keys.length > 0) out[session] = keys;
  }
  return out;
}

/** A mail as `unlinked` holds it: the account does not tell two spellings apart. */
const unlinkedKey = (mail: { account: string; thread: string }): string =>
  mailKey(mail.account.toLowerCase(), mail.thread);

/** The pairs refused, made when the state has none yet. */
function refusedOf(state: MailState): Record<string, string[]> {
  state.unlinked = state.unlinked ?? {};
  return state.unlinked;
}

/** Whether the reader said this session is not this mail's. */
export const isUnlinked = (
  state: MailState,
  session: string,
  mail: { account: string; thread: string },
): boolean => state.unlinked?.[session]?.includes(unlinkedKey(mail)) === true;

/** Remembers that this session is not this mail's, so it is not suggested for it again. */
export function rejectSession(
  state: MailState,
  session: string,
  mail: { account: string; thread: string },
): void {
  if (isUnlinked(state, session, mail)) return;
  const refused = refusedOf(state);
  refused[session] = [...(refused[session] ?? []), unlinkedKey(mail)];
}

function forgetUnlinked(
  state: MailState,
  session: string,
  mail: { account: string; thread: string },
): void {
  const refused = refusedOf(state);
  const rest = (refused[session] ?? []).filter((key) => key !== unlinkedKey(mail));
  if (rest.length === 0) delete refused[session];
  else refused[session] = rest;
}

const sameMail = (one: MailLink, other: { account: string; thread: string }): boolean =>
  one.thread === other.thread && one.account.toLowerCase() === other.account.toLowerCase();

/** The mail added to the session's, once; linking it again refreshes its subject and sender. */
export function addLink(state: MailState, session: string, link: MailLink): void {
  forgetUnlinked(state, session, link);
  const kept = state.links[session] ?? [];
  state.links[session] = kept.some((each) => sameMail(each, link))
    ? kept.map((each) => (sameMail(each, link) ? link : each))
    : [...kept, link];
}

/**
 * The mail taken off the session, and remembered as taken off by hand; a
 * session left with none is forgotten.
 */
export function removeLink(
  state: MailState,
  session: string,
  mail: { account: string; thread: string },
): void {
  rejectSession(state, session, mail);
  const kept = (state.links[session] ?? []).filter((each) => !sameMail(each, mail));
  if (kept.length === 0) delete state.links[session];
  else state.links[session] = kept;
}

/** Whether this prifly keeps extension state; without it there is no board and no chip. */
export const canRemember = (api: ExtensionApi): boolean =>
  api.state !== undefined && (api.features?.includes("state") ?? false);

export async function readState(api: ExtensionApi): Promise<MailState> {
  return parseState(await api.state?.get(DOC));
}

/** Changes the stored document inside `update`, so two changes at once both hold. */
export async function changeState(
  api: ExtensionApi,
  change: (state: MailState) => void,
): Promise<MailState> {
  if (api.state === undefined) throw new Error("This prifly keeps no extension state: update it.");
  const kept = await api.state.update<unknown>(DOC, (current) => {
    const next = parseState(current);
    change(next);
    // Fields this version does not know (a newer one wrote them) stay as they were.
    return { ...(isRecord(current) ? current : {}), ...next };
  });
  return parseState(kept);
}

/** The session with this id; null when prifly does not know it. */
export function sessionOf(api: ExtensionApi, id: string): ExtensionSession | null {
  if (api.features?.includes("session-lookup")) return api.session(id);
  return api.sessions().find((each) => each.id === id) ?? null;
}

/** The sessions linked to this mail. */
export function sessionsOf(api: ExtensionApi, state: MailState, key: string): ExtensionSession[] {
  const mail = parseKey(key);
  return Object.entries(state.links)
    .filter(([, links]) => links.some((each) => sameMail(each, mail)))
    .flatMap(([id]) => sessionOf(api, id) ?? []);
}

export const sessionName = (api: ExtensionApi, id: string): string =>
  sessionOf(api, id)?.title || id.slice(0, 8);
