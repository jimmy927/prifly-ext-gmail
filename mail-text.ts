/**
 * What a model is told of a mail's thread: its newest messages as plain text,
 * with no attachments. Read with `client.thread`, which does not mark anything
 * as read. Nothing here is logged: it is mail text.
 */

import type { GmailClient } from "./gmail";
import type { GmailMessage } from "./gmail-types";
import type { AskMessage } from "./judge-prompt";
import { headerValue, parseAddresses, readMessage } from "./mime";

/** The newest messages one mail sends. */
export const NEWEST_MESSAGES = 4;
/** The most characters of one message. */
export const MESSAGE_CHARS = 1500;

/** The name of a sender, else the address. */
function sender(from: string): string {
  const [box] = parseAddresses(from);
  return box?.name || box?.address || from;
}

/** When a message was written, as the Date header says it, else "". */
function written(message: GmailMessage): string {
  const at = Date.parse(headerValue(message.payload.headers, "Date"));
  return Number.isNaN(at) ? "" : new Date(at).toISOString();
}

/** The newest messages that are not drafts or trashed, oldest first; the reader's own as "the reader". */
export function askMessages(messages: readonly GmailMessage[]): AskMessage[] {
  return messages
    .filter((each) => !each.labelIds.includes("DRAFT") && !each.labelIds.includes("TRASH"))
    .slice(-NEWEST_MESSAGES)
    .map((each) => ({
      by: each.labelIds.includes("SENT")
        ? "the reader"
        : sender(headerValue(each.payload.headers, "From")),
      at: written(each),
      text: readMessage(each.payload).text.slice(0, MESSAGE_CHARS),
    }));
}

/** The thread's newest messages; null when Gmail will not say. */
export async function readThreadText(
  client: GmailClient,
  thread: string,
): Promise<AskMessage[] | null> {
  const got = await client.thread(thread);
  return got.ok ? askMessages(got.value.messages) : null;
}
