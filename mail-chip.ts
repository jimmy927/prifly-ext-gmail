/** A linked mail on its session's banner: who and what, blue while it has an unread message. */

import type { Decoration } from "@prifly/extension-api";
import { chipActions } from "./mail-actions";
import { type MailFace, mailTime, mailUrl, short } from "./mail-face";
import { type MailLink, mailKey } from "./mail-state";

const count = (many: number, one: string): string => `${many} ${one}${many === 1 ? "" : "s"}`;

/** `face` is the thread as Gmail has it; undefined until it is read, and the link's own words then do. */
export function mailChip(
  link: MailLink,
  face: MailFace | undefined,
  sessionId: string,
): Decoration {
  const { from, subject } = face ?? link;
  const about = `${short(from, 24)}: ${short(subject, 40)}`;
  const details = [subject, face === undefined ? from : `${from} · ${mailTime(face.at)}`];
  if (face !== undefined) {
    details.push(
      [count(face.messages, "message"), face.files === 0 ? "" : count(face.files, "file")]
        .filter((each) => each !== "")
        .join(" · "),
    );
    if (face.starred) details.push("Starred");
  }
  details.push(link.account);
  return {
    key: mailKey(link.account, link.thread),
    icon: "gmail",
    label: face?.unread ? `New: ${about}` : about,
    tone: face?.unread ? "info" : "muted",
    details,
    url: mailUrl(link.account, link.thread),
    launcher: "mail",
    actions: chipActions(face, sessionId),
  };
}
