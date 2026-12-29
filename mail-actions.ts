/**
 * The menu of a mail, on the board and on a session's chip: star, read,
 * archive, link and unlink. The reader chose the item, so it is done at once
 * with no confirm card; only a session's own changes wait for one.
 */

import type { ActionPicked, DecorationAction } from "@prifly/extension-api";
import { ACCEPT_PREFIX, FIND_ID, OPEN_PREFIX, REJECT_PREFIX } from "./find-ids";
import { failureText, type GmailClient, type GmailResult } from "./gmail";
import { judgingOf } from "./judging";
import { type MailFace, mailFace, short } from "./mail-face";
import { addLink, parseKey, rejectSession, removeLink, sessionName, sessionOf } from "./mail-state";
import type { MailWorld } from "./mail-world";

const UNLINK = "unlink:";

/** Items that do not apply now are greyed out, so the menu keeps its shape. */
function gmailActions(face: MailFace | undefined): DecorationAction[] {
  return [
    face?.starred
      ? { id: "unstar", label: "Remove the star" }
      : { id: "star", label: "Star", disabled: face === undefined },
    { id: "read", label: "Mark as read", disabled: face?.unread !== true },
    { id: "archive", label: "Archive in Gmail", disabled: face?.inbox !== true },
  ];
}

/**
 * The menu of a mail on the board. `search` is "Find its session" for a mail
 * no session is on, which stands above "Link to session…"; once the mail asks
 * about a session it found, opening that one and the two answers come first
 * instead.
 */
export function cardActions(face: MailFace, search: DecorationAction[] = []): DecorationAction[] {
  const link: DecorationAction = { id: "link", label: "Link to session…", pick: "session" };
  const asks = search.some((row) => row.id.startsWith(ACCEPT_PREFIX));
  return asks ? [...search, ...gmailActions(face), link] : [...gmailActions(face), ...search, link];
}

export const chipActions = (face: MailFace | undefined, sessionId: string): DecorationAction[] => [
  ...gmailActions(face),
  { id: `${UNLINK}${sessionId}`, label: "Unlink from this session" },
];

const done = <T>(got: GmailResult<T>): T => {
  if (!got.ok) throw new Error(failureText(got));
  return got.value;
};

/** The mail as the menu item leaves it. */
function seen(id: string, face: MailFace): MailFace {
  switch (id) {
    case "star": {
      // The star goes on the newest mail someone else sent, so the card shows its date.
      const starredAt = face.notes.findLast((note) => !note.sent)?.at ?? face.at;
      return { ...face, starred: true, starredAt };
    }
    case "unstar":
      return { ...face, starred: false, starredAt: face.at };
    case "read":
      return { ...face, unread: false };
    case "archive":
      return { ...face, inbox: false };
    default:
      return face;
  }
}

/**
 * Gmail keeps stars on messages: a new one goes on the newest the reader did not
 * send, since a sent one is often outside the inbox and the Starred column would
 * not find the thread; on the last when there is no other. Removing takes every one.
 */
async function changeMail(client: GmailClient, id: string, face: MailFace): Promise<string> {
  const name = `“${short(face.subject, 60)}”`;
  switch (id) {
    case "star": {
      const target = face.notes.findLast((note) => !note.sent)?.id ?? face.last;
      const path = `/messages/${encodeURIComponent(target)}/modify`;
      done(await client.request("POST", path, { addLabelIds: ["STARRED"], removeLabelIds: [] }));
      return `Starred ${name}.`;
    }
    case "unstar":
      done(await client.modifyThread(face.thread, [], ["STARRED"]));
      return `Removed the star from ${name}.`;
    case "read":
      done(await client.modifyThread(face.thread, [], ["UNREAD"]));
      return `Marked ${name} as read.`;
    case "archive":
      done(await client.modifyThread(face.thread, [], ["INBOX"]));
      return `Archived ${name}.`;
    default:
      throw new Error(`Nothing to do for ${id}`);
  }
}

/** Carries out a menu item, and answers what to tell the reader; a throw is shown as the failure. */
export async function runAction(
  world: MailWorld,
  key: string,
  id: string,
  picked?: ActionPicked,
): Promise<string> {
  const mail = parseKey(key);
  if (id.startsWith(UNLINK)) {
    const session = id.slice(UNLINK.length);
    await world.change((state) => removeLink(state, session, mail));
    return `Unlinked the mail from ${sessionName(world.api, session)}.`;
  }
  if (id === FIND_ID) {
    const finder = judgingOf(world)?.finder;
    if (finder === undefined) throw new Error("This prifly cannot ask a model yet: update it.");
    return finder.start(key);
  }
  if (id.startsWith(OPEN_PREFIX)) return openFound(world, id.slice(OPEN_PREFIX.length));
  if (id.startsWith(REJECT_PREFIX)) return await reject(world, key, id.slice(REJECT_PREFIX.length));
  const client = world.client(mail.account);
  if (client === null) throw new Error(`${mail.account} is not connected in prifly.`);
  // Read afresh: a reply may have come since the board was drawn, and the star goes on the last message.
  const face = done(await mailFace(client, mail.thread));
  if (id === "link" || id.startsWith(ACCEPT_PREFIX)) {
    const session = id === "link" ? picked?.sessionId : id.slice(ACCEPT_PREFIX.length);
    if (session === undefined) {
      throw new Error("This prifly cannot pick a session yet: update it.");
    }
    await world.change((state) => addLink(state, session, world.linkTo(key, face)));
    judgingOf(world)?.finder.clear(key);
    // The chip's colour and counts come with the thread, if the board did not have it.
    void world.refresh();
    return `Linked to ${sessionName(world.api, session)}.`;
  }
  // The card changes at once; Gmail is told after, and the change is undone if it refuses.
  const undo = world.patch(key, (was) => seen(id, was));
  let said: string;
  try {
    said = await changeMail(client, id, face);
  } catch (caught) {
    undo();
    throw caught;
  }
  await world.refresh(true);
  world.redrawBoard();
  return said;
}

/**
 * The suggested session shown, so the reader can tell whether it is the
 * mail's. Nothing is linked and the mail keeps asking. prifly leaves the
 * board open on top of the session, so the answer says how to see it. It
 * allows this only within the reader's click: nothing may be awaited first.
 */
function openFound({ api }: MailWorld, session: string): string {
  if (api.openSession === undefined) {
    throw new Error("This prifly cannot open a session from here yet: update it.");
  }
  if (sessionOf(api, session) === null) {
    throw new Error("That session is no longer in prifly.");
  }
  api.openSession(session);
  api.log("find_session_opened", { session: session.slice(0, 8) });
  return `“${sessionName(api, session)}” is open behind the board: press Escape to see it.`;
}

/** A suggested session that is not the mail's: remembered, so no search suggests it for this mail again. */
async function reject(world: MailWorld, key: string, session: string): Promise<string> {
  const mail = parseKey(key);
  await world.change((state) => rejectSession(state, session, mail));
  judgingOf(world)?.finder.clear(key);
  world.api.log("find_session_rejected", { session: session.slice(0, 8) });
  const subject = short(world.face(key)?.subject ?? "this mail", 60);
  return `“${sessionName(world.api, session)}” will not be suggested for “${subject}” again.`;
}
