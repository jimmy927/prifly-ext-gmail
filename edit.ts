/**
 * The reader's edit of a mail on the editable card: the text rebuilt the way
 * the session's is, a removed picture marker dropping its image, and the
 * answer that tells the session what went out.
 */

import { markedImageNames, type RichMail, richBody } from "./mail-html";
import { htmlToText, type ReplyEnvelope, rawReply } from "./mime";
import type { MailContent } from "./outgoing";
import type { MailChoice } from "./tool-kit";

/**
 * The mail with the text the reader edited in place of the session's: the
 * HTML is made from it as it is made from `body`, and an image whose marker
 * the reader removed is dropped. A marker naming no image is an error, so
 * nothing goes out with a picture missing.
 */
export function editedContent(content: MailContent, text: string): MailContent | string {
  const names = content.images.map((each) => each.name);
  const marked = markedImageNames(text);
  const unknown = marked.find((name) => !names.includes(name));
  if (unknown !== undefined) {
    return `Not done: [image:${unknown}] names no inline image (the images are ${names.join(", ") || "none"}).`;
  }
  const kept = content.images.filter((each) => marked.includes(each.name));
  const rich: RichMail | string | null = richBody(text, "", kept);
  if (typeof rich === "string") return rich;
  if (rich === null) return { ...content, text, rich: undefined, images: [], html: "" };
  return {
    ...content,
    text: rich.text,
    rich: { html: rich.html, images: rich.images },
    images: rich.images,
    html: "",
  };
}

/** The picture ids an HTML mail refers to as `cid:<id>`, in order. */
const cidsIn = (html: string): string[] =>
  [...html.matchAll(/\bcid:([^\s"'<>)]+)/gi)].flatMap((found) => found[1] ?? []);

/**
 * The mail with exactly the HTML the reader edited on the card: no restyling,
 * its plain text made from it, and a picture whose `cid:` no longer occurs
 * dropped. A `cid:` naming no proposed picture is an error (nothing goes out
 * with a picture missing), and so is an HTML with no visible text and no picture.
 */
export function editedHtmlContent(content: MailContent, html: string): MailContent | string {
  const known = content.images.map((each) => each.id);
  const used = cidsIn(html);
  const unknown = used.find((id) => !known.includes(id));
  if (unknown !== undefined) {
    return `Not done: the edited mail shows a picture “cid:${unknown}” that was never proposed, so nothing was saved or sent.`;
  }
  const text = htmlToText(html);
  if (text.trim() === "" && used.length === 0) {
    return "Not done: the reader emptied the body, so nothing was saved or sent.";
  }
  const kept = content.images.filter((each) => used.includes(each.id));
  return { ...content, text, rich: { html, images: kept }, images: kept, html: "" };
}

/** What goes out of a mail: the content and the subject, the session's or the reader's edit of them. */
export type Final = { content: MailContent; subject: string };

/**
 * The session's mail, or the reader's edit of it when they made one: the
 * text rebuilt like the session's (see `editedContent`), or the reader's HTML
 * as it is (see `editedHtmlContent`), the subject as they left it. Why it cannot go, before anything is written. A forward's text is
 * its note, which may be empty.
 */
export function finalMail(
  content: MailContent,
  subject: string,
  choice: MailChoice,
  noteOnly = false,
): Final | string {
  const edit = choice.edit;
  if (edit === undefined) return { content, subject };
  if (edit.html !== undefined && !noteOnly) {
    const edited = editedHtmlContent(content, edit.html);
    return typeof edited === "string" ? edited : { content: edited, subject: edit.subject.trim() };
  }
  if (!noteOnly && edit.text.trim() === "") {
    return "Not done: the reader emptied the body, so nothing was saved or sent.";
  }
  // Only the subject changed: the session's body, HTML and pictures stay as they are.
  if (edit.text === content.text) return { content, subject: edit.subject.trim() };
  const edited = editedContent(content, edit.text);
  return typeof edited === "string" ? edited : { content: edited, subject: edit.subject.trim() };
}

/** The answer, with what the reader edited when they did, so the session knows what went out. */
export const withEdit = (choice: MailChoice, answer: string): string => {
  const { edit } = choice;
  if (edit === undefined) return answer;
  const told = `${answer}\nThe reader edited the mail before it went out. Final subject: “${edit.subject.trim()}”. Final text:\n${edit.text}`;
  return edit.html === undefined
    ? told
    : `${told}\nThe formatting the reader left (tables, pictures, styles) was kept: the mail went out with their HTML, and that is its plain text.`;
};

/** The raw reply; an edited subject replaces the Subject, and the threading headers stay. */
export const replyRaw = (envelope: ReplyEnvelope, final: Final): string =>
  rawReply(
    { ...envelope, subject: final.subject },
    final.content.text,
    final.content.files,
    final.content.rich,
  );
