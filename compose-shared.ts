/**
 * What the compose tools share: how the answer opens, the two-way card's
 * summary, the headers a card shows, writing a new mail as the reader chose,
 * and what the session wrote of a mail for the name check.
 */

import { failureText, type GmailClient, type GmailResult, type Sent } from "./gmail";
import { listOrRaw } from "./mime";
import type { MailText } from "./names";
import { brokenCopy, extrasText, type MailContent } from "./outgoing";
import { type Args, type MailChoice, text, untrimmed } from "./tool-kit";

/** What every compose tool's description ends with: who decides, and that there is no other way. */
export const READER_DECIDES =
  "The reader sees the mail on a card and chooses there to save it as a draft or send it now, whatever this tool is called; the answer says which they chose (an older prifly's card only confirms what the tool's name says). Never try another way to send mail.";

/** How the answer opens when the reader chose on the two-way card. */
export const SAVED_BY_READER = "The reader saved it as a draft: ";
export const SENT_BY_READER = "The reader sent it: ";

/** The answer as is when the tool's name said what to do; else led by what the reader chose. */
export const told = (choice: MailChoice, answer: string): string =>
  choice.chosen ? `${choice.kind === "draft" ? SAVED_BY_READER : SENT_BY_READER}${answer}` : answer;

/** A two-way card's summary: the mail and who it is for, its pictures and files, and the two ways. */
export const choiceSummary = (
  mail: string,
  content: Pick<MailContent, "images" | "files">,
): string => {
  const extras = extrasText(content);
  return `${mail}${extras === "" ? "" : `,${extras}`}. Save it in Drafts, or send it now.`;
};

/** What the session wrote of a reply, for the name check: the body and html, no subject or recipients. */
export const replyText = (args: Args, body: string): MailText => ({
  body,
  html: untrimmed(args, "html"),
  people: [],
});

/** What the session wrote of a new mail, for the name check. */
export const newText = (args: Args, subject: string, body: string): MailText => ({
  subject,
  body,
  html: untrimmed(args, "html"),
  people: [text(args, "to"), text(args, "cc"), text(args, "bcc")],
});

/** Writes a new mail (not a reply) as the reader chose: a draft in Gmail's Drafts, or sent. */
export async function writeNew(
  client: GmailClient,
  raw: string,
  content: MailContent,
  choice: MailChoice,
): Promise<string> {
  if (choice.kind === "send") {
    return await sentAnswer(client, await client.sendMessage(raw), content, choice);
  }
  const made = await client.createDraft(raw);
  if (!made.ok) return failureText(made);
  const what = `draft ${made.value.id}`;
  const broken = await brokenCopy(client, "Saved", what, made.value.messageId, content);
  return told(
    choice,
    broken ??
      `Draft ${made.value.id} is in Gmail's Drafts: open Drafts to see it. Nothing was sent.`,
  );
}

export type Outgoing = { to: string; cc: string; bcc: string; subject: string; body: string };

export const newHeaders = (mail: Omit<Outgoing, "bcc"> & { bcc?: string }): [string, string][] => [
  ["To", listOrRaw(mail.to)],
  ["Cc", listOrRaw(mail.cc)],
  ["Bcc", listOrRaw(mail.bcc ?? "")],
  ["Subject", mail.subject],
];

/** The answer for a send: the ids, or the error when Gmail's sent copy lost a picture or file. */
export async function sentAnswer(
  client: GmailClient,
  sent: GmailResult<Sent>,
  content: MailContent,
  choice: MailChoice,
): Promise<string> {
  if (!sent.ok) return failureText(sent);
  const what = `message ${sent.value.id} in thread ${sent.value.threadId}`;
  const broken = await brokenCopy(client, "Sent", what, sent.value.id, content);
  if (broken !== null) return told(choice, broken);
  return choice.chosen ? told(choice, `${what}.`) : `Sent: ${what}.`;
}
