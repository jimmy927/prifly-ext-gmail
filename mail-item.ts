/**
 * A thread opened on the board: every message, oldest first, with the history
 * each reply repeats left out. A mail's text is shown as it was written: its
 * Markdown characters are escaped, and nothing is loaded from the web.
 */

import type { LaunchItem, LaunchItemFile } from "@prifly/extension-api";
import type { GmailClient } from "./gmail";
import type { GmailMessage, GmailThread } from "./gmail-types";
import { mailTime, mailUrl } from "./mail-face";
import { type AttachmentInfo, headerValue, parseAddresses, readMessage } from "./mime";

/** What a session's first message and the opened mail can show. */
const PICTURE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
type PictureType = (typeof PICTURE_TYPES)[number];

export type MailPicture = { attachment: AttachmentInfo; mediaType: PictureType; data: string };

const MOST_PICTURES = 20;
/** Of base64, together: what fits in one message. */
const PICTURES_LIMIT = 16_000_000;

/** Messages someone sent; a draft or a trashed one is not part of the conversation. */
const shownMessages = (thread: GmailThread): GmailMessage[] =>
  thread.messages.filter(
    (each) => !each.labelIds.includes("DRAFT") && !each.labelIds.includes("TRASH"),
  );

export function threadFiles(thread: GmailThread): { message: string; file: AttachmentInfo }[] {
  return shownMessages(thread).flatMap((each) =>
    readMessage(each.payload).attachments.map((file) => ({ message: each.id, file })),
  );
}

/** The thread's pictures, as base64: the first twenty that fit; one that cannot be read is left out. */
export async function threadPictures(
  client: GmailClient,
  thread: GmailThread,
): Promise<MailPicture[]> {
  const out: MailPicture[] = [];
  let carried = 0;
  for (const { message, file } of threadFiles(thread)) {
    const mediaType = PICTURE_TYPES.find((type) => type === file.mimeType.toLowerCase());
    const size = Math.ceil(file.size / 3) * 4;
    if (mediaType === undefined || file.attachmentId === "") continue;
    if (out.length >= MOST_PICTURES || carried + size > PICTURES_LIMIT) continue;
    const got = await client.attachment(message, file.attachmentId);
    if (!got.ok || got.value === "") continue;
    const data = Buffer.from(got.value, "base64url").toString("base64");
    carried += data.length;
    out.push({ attachment: file, mediaType, data });
  }
  return out;
}

/** The line a mail program puts over the mail it quotes. */
const QUOTE_HEADS = [
  /^(on|den|am|le|el) .{6,200}(wrote|skrev|schrieb|a écrit|escribió)\b.{0,120}:\s*$/i,
  /^-{3,} ?(original message|ursprungligt meddelande|ursprüngliche nachricht) ?-{3,}$/i,
];

/** Outlook's head: From:, then Sent: or Date: within the next two lines. */
function isOutlookHead(lines: string[], at: number): boolean {
  if (!/^\*?(from|från|von):\*? ?\S/i.test(lines[at] ?? "")) return false;
  const next = lines.slice(at + 1, at + 4).join("\n");
  return /^\*?(sent|date|skickat|datum|gesendet):/im.test(next);
}

function quoteHead(lines: string[], at: number): boolean {
  const line = (lines[at] ?? "").trim();
  // Gmail folds a long "On … wrote:" over two lines.
  const folded = `${line} ${(lines[at + 1] ?? "").trim()}`;
  return (
    QUOTE_HEADS.some((head) => head.test(line) || head.test(folded)) || isOutlookHead(lines, at)
  );
}

/**
 * A reply without the mail it quotes under itself. Answers written between
 * quoted lines are kept with them, and so is a text that is only a quote.
 */
export function withoutHistory(text: string): string {
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((_, index) => quoteHead(lines, index));
  if (at <= 0) return text;
  const quoted = lines.slice(at + 1).map((line) => line.trim());
  const first = quoted.findIndex((line) => line.startsWith(">"));
  const answersBetween =
    first >= 0 && quoted.slice(first).some((line) => line !== "" && !line.startsWith(">"));
  const own = lines.slice(0, at).join("\n").trim();
  return answersBetween || own === "" ? text : own;
}

/** Escapes what Markdown would read as formatting, HTML or a picture. */
const escapeText = (text: string): string => text.replace(/[\\`*_[\]<>#|~&!$]/g, "\\$&");

/** The same, and what it would read as a list, an underline or a code block at a line's start. */
const escapeStart = (text: string): string =>
  escapeText(text)
    .replace(/^(\s*)([-+=])/, "$1\\$2")
    .replace(/^(\s*\d+)([.)])/, "$1\\$2")
    // Four leading spaces would make a code block.
    .replace(/^[ \t]+/, (space) => "\u00a0".repeat(space.length));

/** One line of a mail as Markdown: its web addresses stay links, the rest is plain text. */
function lineMarkdown(line: string): string {
  const [start = "", ...rest] = line.split(/(https?:\/\/[^\s<>"]+)/);
  // The split alternates: text, address, text, …
  const tail = rest.map((part, index) => (index % 2 === 0 ? `<${part}>` : escapeText(part)));
  return [escapeStart(start), ...tail].join("");
}

/** A mail's plain text as Markdown that shows it unchanged, line breaks included. */
export function mailMarkdown(text: string): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .map((line) => (line === "" ? "" : lineMarkdown(line)))
    .join("\n")
    .replace(/([^\n])\n(?=[^\n])/g, "$1\\\n");
}

const nameOf = (from: string): string => {
  const [box] = parseAddresses(from);
  return box?.name || box?.address || from;
};

export function mailItem(
  account: string,
  id: string,
  thread: GmailThread,
  pictures: MailPicture[],
): LaunchItem {
  const messages = shownMessages(thread);
  const read = messages.map((each) => ({ mail: readMessage(each.payload), message: each }));
  const has = (label: string) => messages.some((each) => each.labelIds.includes(label));
  const texts = read.map(({ mail }, index) => {
    const at = Date.parse(mail.date);
    const body = mailMarkdown(index === 0 ? mail.text : withoutHistory(mail.text));
    return {
      by: nameOf(mail.from),
      at: Number.isNaN(at) ? mail.date : mailTime(at),
      text: body === "" ? "(no text)" : body,
    };
  });
  const [first, ...rest] = texts;
  const people = read.flatMap(({ message }) =>
    ["From", "To", "Cc"].flatMap((name) =>
      parseAddresses(headerValue(message.payload.headers, name)).map(
        (box) => box.name || box.address,
      ),
    ),
  );
  const files: LaunchItemFile[] = threadFiles(thread).map(({ message, file }) => {
    const picture = pictures.find((each) => each.attachment.attachmentId === file.attachmentId);
    return {
      id: `${message}/${file.partId}`,
      name: file.filename,
      ...(picture === undefined
        ? { url: mailUrl(account, id) }
        : { data: `data:${picture.mediaType};base64,${picture.data}` }),
    };
  });
  return {
    title: read[0]?.mail.subject.trim() || "(no subject)",
    url: mailUrl(account, id),
    labels: [
      ...(has("UNREAD") ? [{ colour: "blue" as const, name: "Unread" }] : []),
      ...(has("STARRED") ? [{ colour: "yellow" as const, name: "Starred" }] : []),
    ],
    people: [...new Set(people)],
    markdown:
      first === undefined ? "" : `**${escapeText(first.by)}** · ${first.at}\n\n${first.text}`,
    files,
    notes: rest,
  };
}
