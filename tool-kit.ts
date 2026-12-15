/**
 * What every Gmail tool shares: reading its arguments, the `account`
 * argument, picking the connection, and the card every write waits for (for
 * a mail, the card where the reader chooses draft or send). A write that is
 * not confirmed sends nothing and says so.
 */

import type { ConfirmMail, ConfirmSpec, ExtensionApi } from "@prifly/extension-api";
import { NO_CONNECTION, pickConnection } from "./connection";
import { type GmailClient, gmailClient } from "./gmail";
import { htmlToText } from "./mime";

export type Args = Record<string, unknown>;

export const CANCELLED = "Not done: you cancelled";

export const NO_CONFIRM =
  "Not done: this prifly cannot show a confirm card, and Gmail is never changed without one. Update prifly.";

const ACCOUNT_PROPERTY = {
  type: "string",
  description:
    "The Google account's email, when several are connected. Left out: the Gmail setting's account, else the first connected one.",
};

/** A string argument, trimmed; "" when missing. */
export function text(args: Args, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value.trim() : "";
}

/** A string argument as given, for a mail's body. */
export function untrimmed(args: Args, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value : "";
}

/** A list argument: an array of strings, or one string split on commas. */
export function strings(args: Args, key: string): string[] {
  const value = args[key];
  const all = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  return all
    .filter((each): each is string => typeof each === "string")
    .map((each) => each.trim())
    .filter((each) => each !== "");
}

export function schema(
  properties: Record<string, unknown>,
  required: string[],
): Record<string, unknown> {
  return {
    type: "object",
    properties: { ...properties, account: ACCOUNT_PROPERTY },
    required,
    additionalProperties: false,
  };
}

export type Session = { api: ExtensionApi; client: GmailClient; account: string };

/** Runs `run` with a client for the right account, or answers why there is none. */
export async function withGmail(
  api: ExtensionApi | null,
  args: Args,
  run: (session: Session) => Promise<string>,
): Promise<string> {
  const given = text(args, "account");
  const connection = api === null ? null : pickConnection(api, given === "" ? undefined : given);
  if (api === null || api.connections === undefined || connection === null) return NO_CONNECTION;
  const client = gmailClient({
    connections: api.connections,
    connection: connection.id,
    account: connection.account,
  });
  return await run({ api, client, account: connection.account });
}

/**
 * Shows the confirm card for a write. Null when the reader confirmed, so the
 * write goes ahead; otherwise the text the tool answers instead of writing.
 */
export async function confirmFirst(api: ExtensionApi, spec: ConfirmSpec): Promise<string | null> {
  if (api.confirm === undefined) return NO_CONFIRM;
  return (await api.confirm(spec)) ? null : CANCELLED;
}

/** What becomes of a mail: saved in Drafts, or sent. */
export type MailKind = "draft" | "send";

/**
 * What the reader changed of a mail on the editable card: its subject and plain
 * text as they left them. `html` is set when they edited an HTML mail's body
 * (feature "choose-mail-edit-html"): the cleaned HTML with pictures as
 * `cid:<id>`, and `text` is then made from it.
 */
export type MailEdit = { subject: string; text: string; html?: string };

/**
 * What a mail tool does, whether the reader chose it on a two-way card (else
 * the tool's name said it), and what they edited there (only when they
 * changed the subject or the text).
 */
export type MailChoice = { kind: MailKind; chosen: boolean; edit?: MailEdit };

/** prifly's two-way mail card (extension API v0.10.0), not yet in the API types this builds against. */
type ChooseMail = (spec: ConfirmSpec & { mail: ConfirmMail }) => Promise<MailKind | null>;

/**
 * prifly's editable mail card ("choose-mail-edit"): the two-way card with subject and text editable; null is Cancel.
 * `html` comes only with the feature "choose-mail-edit-html", for an HTML mail whose body the reader changed.
 */
type ChooseMailEdit = (
  spec: ConfirmSpec & { mail: ConfirmMail },
) => Promise<{ choice: MailKind; subject: string; text: string; html?: string } | null>;

/** prifly's editable confirm card ("confirm-edit"): `content` as editable text; null is Cancel. */
export type ConfirmEdit = (spec: ConfirmSpec & { content: string }) => Promise<string | null>;

/** The editable card: the reader's subject and text, or the HTML they edited in place. */
async function askEditable(
  api: ExtensionApi,
  editable: ChooseMailEdit,
  spec: ConfirmSpec & { mail: ConfirmMail },
  card: { title: string; summary: string },
): Promise<MailChoice | string> {
  const htmlFeature = api.features?.includes("choose-mail-edit-html") === true;
  // Where prifly edits HTML in place, an HTML mail asks for it with `editHtml`; a host that
  // ignores it answers a changed `text` without `html`, which rebuilds the mail from the text.
  const inPlace = htmlFeature && (spec.mail.html ?? "") !== "";
  const mail = { ...spec.mail, draft: false, ...(inPlace ? { editHtml: true } : {}) };
  const chosen = await editable.call(api, { ...spec, ...card, mail });
  if (chosen === null) return CANCELLED;
  const { subject } = chosen;
  // A prifly without the feature never sends html; one that does not know it is not trusted with it.
  const html = htmlFeature ? chosen.html : undefined;
  if (html !== undefined) {
    // The answer's text is the proposed one: the edit's text is made from the HTML that goes out.
    const edit = { subject, text: htmlToText(html), html };
    return { kind: chosen.choice, chosen: true, edit };
  }
  const { text } = chosen;
  const changed = subject !== spec.mail.subject || text !== spec.mail.text;
  return changed
    ? { kind: chosen.choice, chosen: true, edit: { subject, text } }
    : { kind: chosen.choice, chosen: true };
}

/**
 * Asks the reader about a mail. Where prifly has the editable card
 * ("choose-mail-edit"), the reader also edits the subject and text there, and
 * the answer carries the edit when they changed either. Otherwise, where
 * prifly has the two-way card
 * ("choose-mail"), it shows `card`'s neutral title and summary over the mail
 * and the reader picks Save as draft or Send now, whatever the tool is
 * called. An older prifly shows `spec` on a confirm card, and confirming does
 * `kind`, what the tool's name says. Answers the choice, or the text the
 * tool answers instead of writing.
 */
export async function askMail(
  api: ExtensionApi,
  spec: ConfirmSpec & { mail: ConfirmMail },
  kind: MailKind,
  card: { title: string; summary: string },
): Promise<MailChoice | string> {
  const editable = (api as ExtensionApi & { chooseMailEdit?: ChooseMailEdit }).chooseMailEdit;
  if (api.features?.includes("choose-mail-edit") && editable !== undefined) {
    return await askEditable(api, editable, spec, card);
  }
  const choose = (api as ExtensionApi & { chooseMail?: ChooseMail }).chooseMail;
  if (api.features?.includes("choose-mail") && choose !== undefined) {
    const chosen = await choose.call(api, {
      ...spec,
      ...card,
      mail: { ...spec.mail, draft: false },
    });
    return chosen === null ? CANCELLED : { kind: chosen, chosen: true };
  }
  return (await confirmFirst(api, spec)) ?? { kind, chosen: false };
}
