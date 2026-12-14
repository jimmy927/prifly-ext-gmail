/**
 * The menu of a mail, on the board and on a session's chip: star, read,
 * archive, link and unlink. The reader chose the item, so it is done at once
 * with no confirm card; only a session's own changes wait for one.
 */

import type { ActionPicked, DecorationAction } from "@prifly/extension-api";
import { failureText, type GmailClient, type GmailResult } from "./gmail";
import { type MailFace, mailFace, short } from "./mail-face";
import { addLink, parseKey, removeLink, sessionName } from "./mail-state";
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

export const cardActions = (face: MailFace): DecorationAction[] => [
  ...gmailActions(face),
  { id: "link", label: "Link to session…", pick: "session" },
];

export const chipActions = (face: MailFace | undefined, sessionId: string): DecorationAction[] => [
  ...gmailActions(face),
  { id: `${UNLINK}${sessionId}`, label: "Unlink from this session" },
];

const done = <T>(got: GmailResult<T>): T => {
  if (!got.ok) throw new Error(failureText(got));
  return got.value;
};

/** Gmail keeps stars on messages: a new one goes on the last, and removing takes every one. */
async function changeMail(client: GmailClient, id: string, face: MailFace): Promise<string> {
  const name = `“${short(face.subject, 60)}”`;
  switch (id) {
    case "star": {
      const path = `/messages/${encodeURIComponent(face.last)}/modify`;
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
  const client = world.client(mail.account);
  if (client === null) throw new Error(`${mail.account} is not connected in prifly.`);
  // Read afresh: a reply may have come since the board was drawn, and the star goes on the last message.
  const face = done(await mailFace(client, mail.thread));
  if (id === "link") {
    if (picked === undefined) throw new Error("This prifly cannot pick a session yet: update it.");
    await world.change((state) => addLink(state, picked.sessionId, world.linkTo(key, face)));
    // The chip's colour and counts come with the thread, if the board did not have it.
    void world.refresh();
    return `Linked to ${sessionName(world.api, picked.sessionId)}.`;
  }
  const said = await changeMail(client, id, face);
  await world.refresh(true);
  return said;
}
