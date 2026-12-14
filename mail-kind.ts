/**
 * What kind of mail a message is, from its headers alone (no body is read):
 * an ordinary one, an automatic reply such as an out-of-office, or a delivery
 * failure. Kept conservative: only what the headers say outright is "auto".
 * Mail a ticket system sends as `Auto-Submitted: auto-generated` is ordinary.
 */

import type { Header } from "./gmail-types";
import { headerValue } from "./mime";

export type MailKind = "mail" | "auto" | "bounce";

const BOUNCE_SENDERS = /^(mailer-daemon|postmaster)$/i;

/** The words a bounce's own program puts in the sender's name. */
const BOUNCE_NAMES = /^(mail delivery (sub)?system|mail delivery failed|postmaster)$/i;

/** A delivery failure: from the mail system, or a delivery-status report. */
function isBounce(headers: Header[], address: string, name: string): boolean {
  const local = address.split("@")[0] ?? "";
  if (BOUNCE_SENDERS.test(local) || BOUNCE_NAMES.test(name.trim())) return true;
  const type = headerValue(headers, "Content-Type").toLowerCase();
  return type.includes("delivery-status");
}

/** A read receipt (disposition notification): somebody opened the mail, which is not a reply. */
function isReceipt(headers: Header[]): boolean {
  return headerValue(headers, "Content-Type").toLowerCase().includes("disposition-notification");
}

/** An automatic reply: what the sender's program says it is, or Exchange's own out-of-office. */
function isAutoReply(headers: Header[]): boolean {
  const submitted = headerValue(headers, "Auto-Submitted").trim().toLowerCase();
  if (submitted.startsWith("auto-replied")) return true;
  if (headerValue(headers, "X-Autoreply") !== "" || headerValue(headers, "X-Autorespond") !== "") {
    return true;
  }
  if (headerValue(headers, "Precedence").trim().toLowerCase() === "auto_reply") return true;
  // Exchange and Outlook: a reply it wrote from the Out of Office rule carries both of these.
  const subject = headerValue(headers, "Subject").trim().toLowerCase();
  const exchange = headerValue(headers, "X-Auto-Response-Suppress") !== "";
  return (
    exchange && /^(automatic reply|out of office|autosvar|automatische antwort)\s*:/.test(subject)
  );
}

export function kindOf(headers: Header[], address: string, name: string): MailKind {
  if (isReceipt(headers)) return "auto";
  if (isBounce(headers, address, name)) return "bounce";
  return isAutoReply(headers) ? "auto" : "mail";
}
