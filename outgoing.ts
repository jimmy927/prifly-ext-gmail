/**
 * What an outgoing mail carries besides its headers: the local files and
 * inline images the arguments name, read now and held to Gmail's size limit,
 * the card text that lists them, and the check that Gmail's saved copy still
 * has them all.
 */

import { readFile } from "node:fs/promises";
import { basename, extname, isAbsolute } from "node:path";
import type { ConfirmMail } from "@prifly/extension-api";
import { failureText, type GmailClient } from "./gmail";
import { pictureSize } from "./image-size";
import {
  type ImageFile,
  markdownInBody,
  markdownRefusal,
  type RichMail,
  richBody,
} from "./mail-html";
import { mailText, tooWide } from "./mail-layout";
import {
  type FileAttachment,
  type InlineImage,
  listForPeople,
  type RichContent,
  savedCopyProblems,
} from "./mime";
import { type Args, strings, untrimmed } from "./tool-kit";

/** Gmail's own limit for what a mail carries. */
const MAX_ATTACHED_BYTES = 25 * 1024 * 1024;

const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
};

const WEBP_REFUSAL =
  "is a webp picture, which classic Outlook cannot draw: convert it to PNG or JPEG and pass that file.";

/** Whether the bytes are a webp file, whatever its name says. */
const isWebp = (bytes: Uint8Array): boolean =>
  bytes.length >= 12 &&
  String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
  String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP";

const TYPES: Record<string, string> = {
  ...IMAGE_TYPES,
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".html": "text/html",
  ".json": "application/json",
  ".zip": "application/zip",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export const ATTACHMENTS_PROPERTY = {
  type: "array",
  items: { type: "string" },
  description: "Absolute paths of local files to attach.",
};

export const INLINE_IMAGES_PROPERTY = {
  type: "array",
  items: {
    type: "object",
    properties: {
      name: {
        type: "string",
        description: "The name the [image:name] marker in `body` or `html` uses.",
      },
      path: { type: "string", description: "Absolute path of a png, jpeg or gif file." },
    },
    required: ["name", "path"],
    additionalProperties: false,
  },
  description:
    "Pictures that show inside the mail, each at a line of its own in `body` or `html` reading [image:name] (in `html` as its own paragraph, `<p>[image:name]</p>`). A picture is shown at most 680 px wide and never enlarged, whatever its pixels: pass the file as it is and do not size it yourself. For a screenshot whose text must be read, capture or crop to the part that matters, at most about 950 CSS px wide (a whole wide page becomes too small to read); a scale of 1.5 or 2 keeps it sharp.",
};

/** A mail tool's `body`: plain text, never Markdown; given instead of `html`. */
export const BODY_PROPERTY = {
  type: "string",
  description:
    "The mail as plain text exactly as the recipient reads it, for a short mail with no formatting. Pass `body` or `html`, one of them. Markdown is refused: `**`, `*…*`, `#` headings and `[text](url)` would show as typed. For a table, list, bold, heading, link or picture pass `html` instead.",
};

export const HTML_PROPERTY = {
  type: "string",
  description:
    "The mail as plain HTML tags with no style, class or colour (<p>, <br>, <b>, <i>, <a href>, <ul>, <ol>, <li>, <h3>, <table> with <tr>, <th>, <td>), which may hold [image:name] markers. Pass `html` or `body`, one of them. The tool adds one fixed style and makes the plain-text copy itself. A mail is plain text or HTML, never Markdown. A table of more than 4 columns is refused. If both are given, `html` is used and `body` ignored.",
};

/** Why a mail tool has no mail to send: neither `body` nor `html`, or an `html` with no words. */
const NO_MAIL = "Not done: pass `body` (plain text) or `html` (a formatted mail), one of them.";

/**
 * The text of the mail the arguments hold: `html` as plain text when it is
 * given (then `body` is ignored), else `body`.
 */
export function mailBody(args: Args): string {
  const html = untrimmed(args, "html");
  return html.trim() === "" ? untrimmed(args, "body") : mailText(html);
}

/** The refusal for a mail with no words (`body` is what `mailBody` made), or null. */
export function noMail(args: Args, body: string): string | null {
  if (untrimmed(args, "html").trim() === "" && untrimmed(args, "body").trim() === "") {
    return NO_MAIL;
  }
  return body.trim() === "" ? "Not done: the `html` has no visible text." : null;
}

export function size(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.ceil(bytes / 1024)} KB`;
}

const readError = (path: string, error: unknown): string =>
  `Not done: cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`;

/** The local files to attach, read now, or why they cannot be. */
async function localFiles(paths: string[]): Promise<FileAttachment[] | string> {
  const files: FileAttachment[] = [];
  for (const path of paths) {
    if (!isAbsolute(path)) return `Not done: ${path} is not an absolute path.`;
    try {
      const bytes = new Uint8Array(await readFile(path));
      const mimeType = TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
      files.push({ filename: basename(path), mimeType, bytes });
    } catch (error) {
      return readError(path, error);
    }
  }
  return files;
}

/** One `inline_images` entry, its file read now, or why it cannot be used. */
async function localImage(entry: Args): Promise<ImageFile | string> {
  const name = typeof entry["name"] === "string" ? entry["name"].trim() : "";
  const path = typeof entry["path"] === "string" ? entry["path"].trim() : "";
  if (name === "" || path === "") return "Not done: every inline image needs a name and a path.";
  if (!isAbsolute(path)) return `Not done: ${path} is not an absolute path.`;
  const extension = extname(path).toLowerCase();
  if (extension === ".webp") return `Not done: ${path} ${WEBP_REFUSAL}`;
  const mimeType = IMAGE_TYPES[extension];
  if (mimeType === undefined) return `Not done: ${path} is not a png, jpeg or gif image.`;
  try {
    const bytes = new Uint8Array(await readFile(path));
    if (isWebp(bytes)) return `Not done: ${path} ${WEBP_REFUSAL}`;
    const size = pictureSize(bytes);
    if (size === null) {
      return `Not done: ${path} is not a picture a mail client can draw (damaged, or not really a png, jpeg or gif).`;
    }
    return { name, filename: basename(path), mimeType, bytes, width: size.width };
  } catch (error) {
    return readError(path, error);
  }
}

/** The `inline_images` argument, each file read now, or why one cannot be used. */
async function localImages(args: Args): Promise<ImageFile[] | string> {
  const given = args["inline_images"];
  if (given === undefined) return [];
  if (!Array.isArray(given)) return "Not done: inline_images must be a list of {name, path}.";
  const images: ImageFile[] = [];
  for (const each of given as unknown[]) {
    const image = await localImage(typeof each === "object" && each !== null ? (each as Args) : {});
    if (typeof image === "string") return image;
    images.push(image);
  }
  return images;
}

function tooBig(files: { bytes: Uint8Array }[]): string | null {
  const total = files.reduce((sum, each) => sum + each.bytes.length, 0);
  return total > MAX_ATTACHED_BYTES
    ? `Not done: the attachments come to ${size(total)}, over Gmail's 25 MB.`
    : null;
}

/** `more` and the local files `attachments` names, read now, or why they cannot go. */
export async function filesFor(
  args: Args,
  more: FileAttachment[] = [],
): Promise<FileAttachment[] | string> {
  const local = await localFiles(strings(args, "attachments"));
  if (typeof local === "string") return local;
  const files = [...more, ...local];
  return tooBig(files) ?? files;
}

/** The files, pictures and HTML of a mail beside its plain body. */
export type MailContent = {
  /** The plain text that goes out, with the markers resolved. */
  text: string;
  /** The HTML and identified images; undefined for a plain mail. */
  rich: RichContent | undefined;
  images: InlineImage[];
  files: FileAttachment[];
  /** The `html` argument as given, for the card; "" when the tool made the HTML from `body`. */
  html: string;
};

/**
 * What the tool arguments make of the mail (`body` is `mailBody(args)`): its
 * files, pictures and HTML, or why it cannot go. With `html` that is the mail
 * and `body` is not read.
 */
export async function mailContent(
  args: Args,
  body: string,
  more: FileAttachment[] = [],
): Promise<MailContent | string> {
  const html = untrimmed(args, "html");
  const wide = html.trim() === "" ? null : tooWide(html);
  if (wide !== null) return wide;
  const files = await filesFor(args, more);
  if (typeof files === "string") return files;
  const imageFiles = await localImages(args);
  if (typeof imageFiles === "string") return imageFiles;
  const big = tooBig([...files, ...imageFiles]);
  if (big !== null) return big;
  const markdown = html.trim() === "" ? markdownInBody(body) : null;
  if (markdown !== null) return markdownRefusal(markdown);
  const rich: RichMail | string | null = richBody(body, html, imageFiles);
  if (typeof rich === "string") return rich;
  if (rich === null) return { text: body, rich: undefined, images: [], files, html: "" };
  return {
    text: rich.text,
    rich: { html: rich.html, images: rich.images },
    images: rich.images,
    files,
    html: html.trim() === "" ? "" : html,
  };
}

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** " with 2 inline images and 1 attachment" for a card summary; "" for a plain mail. */
export function extrasText(content: Pick<MailContent, "images" | "files">): string {
  const parts = [
    content.images.length > 0 ? count(content.images.length, "inline image") : "",
    content.files.length > 0 ? count(content.files.length, "attachment") : "",
  ].filter((each) => each !== "");
  return parts.length === 0 ? "" : ` with ${parts.join(" and ")}`;
}

/** Headers whose names people read: shown decoded, not as RFC 2047 encoded-words. */
const ADDRESS_HEADERS = new Set(["To", "Cc", "Bcc"]);

/** What a confirm card shows of a mail: its headers, its pictures and files, then its text as written. */
export function mailDetails(
  headers: [string, string][],
  content: Pick<MailContent, "images" | "files" | "html">,
  body: string,
): string {
  const lines = headers
    .filter(([, value]) => value !== "")
    .map(([name, value]) => `${name}: ${ADDRESS_HEADERS.has(name) ? listForPeople(value) : value}`);
  if (content.images.length > 0) {
    lines.push(
      "Inline images:",
      ...content.images.map(
        (each) => `- ${each.name} (${each.filename}, ${size(each.bytes.length)})`,
      ),
    );
  }
  if (content.files.length > 0) {
    lines.push(
      "Attachments:",
      ...content.files.map((each) => `- ${each.filename} (${size(each.bytes.length)})`),
    );
  }
  const shown = [...lines, "", body];
  if (content.html !== "") shown.push("", "HTML version:", content.html);
  return shown.join("\n");
}

/** The envelope and kind of a mail for its card; `account` is the signed-in address. */
export type MailEnvelope = {
  account: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  /** True for the draft tools, which only save on a confirm card; the two-way card sets it false. */
  draft: boolean;
};

/**
 * The mail a confirm card draws: the text and the HTML that actually go out
 * (`cid:` refs resolve to `images` by id), and every file it carries (for a
 * forward, `content.files` already holds the original's attachments).
 */
export function cardMail(
  envelope: MailEnvelope,
  content: Pick<MailContent, "rich" | "files">,
  text: string,
): ConfirmMail {
  const mail: ConfirmMail = {
    from: envelope.account,
    // The card is read by people: names in plain Unicode, not the header's encoded-words.
    to: listForPeople(envelope.to),
    subject: envelope.subject,
    text,
  };
  if (envelope.cc !== "") mail.cc = listForPeople(envelope.cc);
  if (envelope.bcc !== "") mail.bcc = listForPeople(envelope.bcc);
  if (envelope.draft) mail.draft = true;
  if (content.rich !== undefined) {
    mail.html = content.rich.html;
    // `name` (the [image:name] marker) is not in @prifly/extension-api v0.8.0's ConfirmMailImage yet;
    // a newer prifly captions the picture with it and places it at its marker after an edit.
    mail.images = content.rich.images.map((each) => ({
      id: each.id,
      mimeType: each.mimeType,
      bytes: each.bytes,
      name: each.name,
    }));
  }
  if (content.files.length > 0) {
    mail.attachments = content.files.map((each) => ({
      filename: each.filename,
      mimeType: each.mimeType,
      size: each.bytes.length,
      bytes: each.bytes,
    }));
  }
  return mail;
}

/**
 * Reads the saved message back and answers the error text when Gmail's copy
 * lost a picture or file ("Saved" for a draft, "Sent" for a mail), else null.
 * A plain mail with no files is not worth failing over when the read-back
 * itself fails.
 */
export async function brokenCopy(
  client: GmailClient,
  done: "Saved" | "Sent",
  what: string,
  messageId: string,
  content: MailContent,
): Promise<string | null> {
  const names = [...content.images, ...content.files].map((each) => each.filename);
  const checked = content.rich !== undefined || names.length > 0;
  const got = messageId === "" ? null : await client.message(messageId);
  let problems: string[] = [];
  if (got === null || !got.ok) {
    if (checked) {
      const why = got === null ? "Gmail gave no message id" : failureText(got);
      problems = [`it could not be read back to check it (${why})`];
    }
  } else problems = savedCopyProblems(got.value.payload, names);
  if (problems.length === 0) return null;
  return `${done}, but Gmail's copy is broken: ${what}: ${problems.join("; ")}.`;
}
