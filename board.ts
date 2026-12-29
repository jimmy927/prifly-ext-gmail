/**
 * The board behind "From a Gmail mail…": Unread and Starred, or the one row
 * that says what is missing (a sign-in, a newer prifly, Gmail not answering).
 */

import type { ExtensionConnection, LaunchBoard, LaunchChoice } from "@prifly/extension-api";
import { byUse, chooseAccount } from "./connection";
import { searchable } from "./find-session";
import { judgingOf } from "./judging";
import { hasBusyStatus, type LaunchStatus, type StatusChoice } from "./launch-status";
import { cardActions } from "./mail-actions";
import { type MailFace, mailTime, mailUrl, short } from "./mail-face";
import { canRemember, mailKey, sessionsOf } from "./mail-state";
import { contextOf, statusOf } from "./mail-status";
import { COLUMN_MAX, type MailWorld, type Trouble } from "./mail-world";
import { signIn } from "./sign-in";

/** Shown on a card while the model is asked whose move it is. */
const asking = (world: MailWorld): LaunchStatus => ({
  tone: "muted",
  text: "Asking the model whose move it is…",
  ...(hasBusyStatus(world.api) ? { busy: true } : {}),
});

const SIGN_IN = "setup:sign-in";
const RETRY = "setup:retry";
const UPDATE = "setup:update";
const ADD = "setup:add";
const USE = "setup:use:";

/** Opening the board with mail older than this asks Gmail first. */
const STALE_MS = 15_000;

export const isSetupRow = (key: string): boolean => key.startsWith("setup:");

function troubleRow(trouble: Trouble): LaunchChoice {
  switch (trouble.kind) {
    case "not-connected":
      return {
        key: SIGN_IN,
        title: "Sign in to Google",
        detail: "Opens your browser. Your unread and starred mail then shows here.",
      };
    case "signed-out":
      return {
        key: SIGN_IN,
        title: `Sign in to Google again as ${trouble.account}`,
        detail: "Google ended the sign-in. Opens your browser.",
        tone: "warning",
      };
    case "failed":
      return {
        key: RETRY,
        title: "Gmail could not be read. Try again",
        detail: short(trouble.message, 300),
        tone: "warning",
      };
  }
}

/** Takes the step a row stands for, and answers what to tell the reader. */
export async function runSetup(world: MailWorld, key: string): Promise<string> {
  if (key === SIGN_IN) {
    // With no account in use (one the setting names, say), another one is added.
    const account = world.connection()?.account ?? "new";
    const said = await signIn(world.api, account);
    await world.refresh(true);
    return said;
  }
  if (key === ADD) {
    const said = await signIn(world.api, "new");
    await world.refresh(true);
    return said;
  }
  if (key.startsWith(USE)) {
    const account = key.slice(USE.length);
    await chooseAccount(world.api, account);
    await world.refresh(true);
    return `The Gmail board now shows ${account}.`;
  }
  if (key === RETRY) {
    await world.refresh(true);
    return world.trouble === null ? "" : "Gmail still does not answer.";
  }
  return "Update prifly to see your mail here.";
}

/** The account in use is named under the board; one row per other account, and one to add another. */
function accountRows(world: MailWorld, current: string | undefined): LaunchChoice[] {
  const all = world.api.connections?.list("google") ?? [];
  // Nothing connected: the sign-in row is the one way to add an account.
  if (all.length === 0) return [];
  const now = (current ?? "").toLowerCase();
  // One row per address: prifly can hold the same account twice, and the one pick uses is the best.
  const best = new Map<string, ExtensionConnection>();
  for (const each of [...all].sort(byUse)) {
    const address = each.account.toLowerCase();
    if (!best.has(address)) best.set(address, each);
  }
  const copies = (address: string) =>
    all.filter((each) => each.account.toLowerCase() === address).length;
  const others = [...best].filter(([address]) => address !== now);
  return [
    ...others.map(([address, each]) => ({
      key: `${USE}${each.account}`,
      title: `Show ${each.account} instead`,
      detail:
        `Connected as ${each.client}` +
        (each.state === "needs-sign-in" ? ", needs sign-in" : "") +
        (copies(address) > 1
          ? `, ${copies(address)} connections: remove the extra in Vault → Connections`
          : ""),
    })),
    { key: ADD, title: "Add another Google account", detail: "Opens your browser." },
  ];
}

/** Sender, subject: what a person would search by. */
function matches(face: MailFace, words: string[]): boolean {
  const text = `${face.from} ${face.subject}`.toLowerCase();
  return words.every((word) => text.includes(word));
}

function card(world: MailWorld, account: string, face: MailFace, group: string): StatusChoice {
  const key = mailKey(account, face.thread);
  const sessions = sessionsOf(world.api, world.state, key);
  const names = sessions.map((session) => `“${short(session.title, 50)}”`).join(", ");
  // Where prifly draws a status: whose move the mail is, or that a session is being looked for.
  const judging = judgingOf(world);
  const finder = judging === null || !searchable(world, key) ? null : judging.finder;
  // A mail linked another way (a session's own tool, say) ends any search that was under way.
  if (judging !== null && finder === null) judging.finder.clear(key);
  const status =
    judging === null
      ? null
      : (finder?.status(key) ??
        (judging.judge.asking(key) ? asking(world) : null) ??
        statusOf(
          account,
          contextOf(world.api, world.state, account, face),
          judging.judge.stored(key),
          Date.now(),
        ));
  const choice: StatusChoice = {
    key,
    title: face.subject,
    group,
    detail: `${face.from} · ${mailTime(group === "starred" ? face.starredAt : face.at)}`,
    url: mailUrl(account, face.thread),
    actions: cardActions(face, finder?.actions(key)),
    ...(status === null ? {} : { status }),
    badges: {
      ...(face.messages > 1 ? { comments: face.messages } : {}),
      attachments: face.files,
    },
    ...(group === "starred" && face.unread ? { stripes: ["blue" as const] } : {}),
  };
  if (sessions.length === 0) return choice;
  return {
    ...choice,
    started: true,
    input: {
      title: `Already a session: ${names}. Type “again” to start another one anyway.`,
      placeholder: "again",
    },
  };
}

const columnName = (name: string, more: boolean): string =>
  more ? `${name} (newest ${COLUMN_MAX})` : name;

export async function boardChoices(
  world: MailWorld,
  query: string,
): Promise<LaunchChoice[] | LaunchBoard> {
  if (!canRemember(world.api)) {
    return [{ key: UPDATE, title: "Update prifly to see your mail here", tone: "warning" }];
  }
  // Typing in the filter answers from what is in hand.
  if (query.trim() === "" || !world.loaded()) await world.fresherThan(STALE_MS);
  const { trouble } = world;
  const account = world.connection()?.account;
  // Gmail failing once leaves the mail last read on the board, with the way to try again under it.
  const readable = trouble === null || trouble.kind === "failed";
  if (account === undefined || !readable || !world.loaded()) {
    return [troubleRow(trouble ?? { kind: "not-connected" }), ...accountRows(world, account)];
  }
  await world.opened();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const { unread, starred, more } = world.columns();
  const cards = (faces: MailFace[], group: string): StatusChoice[] =>
    faces.filter((face) => matches(face, words)).map((face) => card(world, account, face, group));
  const items = [...cards(unread, "unread"), ...cards(starred, "starred")];
  // The model is asked in the background, never waited for: its answer comes
  // back through `launchChanged`, which has the board ask again.
  judgingOf(world)?.judge.consider();
  return {
    columns: [
      { id: "unread", name: columnName("Unread", more.unread) },
      { id: "starred", name: columnName("Starred", more.starred) },
    ],
    items,
    actions: [...(trouble === null ? [] : [troubleRow(trouble)]), ...accountRows(world, account)],
  };
}
