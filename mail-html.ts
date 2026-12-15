/**
 * Pictures inside a mail's text: the `[image:name]` markers a body carries,
 * the HTML made from a plain body, and the plain and HTML versions with the
 * markers resolved. Pure; the files are read by the tools.
 */

import { mailText, styledMail } from "./mail-layout";
import type { InlineImage } from "./mime";

/** An image as the tool read it, before it gets its Content-ID. */
export type ImageFile = Omit<InlineImage, "id">;

/** A mail with pictures or HTML: its plain alternative, its HTML and the images with their ids. */
export type RichMail = { text: string; html: string; images: InlineImage[] };

const MARKER_LINE = /^\s*\[image:\s*([^\]\r\n]+?)\s*\]\s*$/;
const MARKER_ANY = /\[image:\s*([^\]\r\n]+?)\s*\]/g;
const BULLET = /^\s*[-*]\s+(.*)$/;

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** `ii_` and twelve random hex digits: Gmail's own style of inline image id. */
function newImageId(): string {
  return `ii_${Buffer.from(crypto.getRandomValues(new Uint8Array(6))).toString("hex")}`;
}

/**
 * The widest a picture is shown in a mail, in CSS pixels: a screenshot of about
 * 950 CSS px at scale 1.5 then has its text about as large as the mail's own.
 */
export const MAIL_PICTURE_WIDTH = 680;

/**
 * The picture at min(680, its own width). The size is given twice because mail
 * clients disagree: Outlook for Windows (Word) reads only the `width`
 * attribute and ignores CSS width and max-width on images; Apple Mail on macOS
 * ignores the attribute on cid: images and reads the CSS; `max-width:100%`
 * shrinks it on a phone or in a narrow table cell, `height:auto` keeps its
 * proportions. No height attribute, so a shrunk picture is not squashed.
 */
const imageTag = (image: InlineImage): string => {
  const width = Math.min(MAIL_PICTURE_WIDTH, image.width);
  return `<img src="cid:${image.id}" alt="${escapeHtml(image.name)}" width="${width}" style="width:${width}px;max-width:100%;height:auto">`;
};

type Run = { kind: "p" | "ul"; items: string[] };

function runHtml(run: Run): string {
  const items = run.items.map(escapeHtml);
  if (run.kind === "p") return `<p>${items.join("<br>")}</p>`;
  return `<${run.kind}>${items.map((each) => `<li>${each}</li>`).join("")}</${run.kind}>`;
}

/** A non-blank line as a bullet item (without its bullet) or paragraph text; a number stays as written. */
function classify(line: string): { kind: Run["kind"]; text: string } {
  const bullet = BULLET.exec(line);
  if (bullet !== null) return { kind: "ul", text: bullet[1] ?? "" };
  return { kind: "p", text: line.trim() };
}

/**
 * A plain body as HTML: blank lines split paragraphs, a single line break
 * inside one becomes `<br>`, `- ` / `* ` lines a `<ul>`, and a marker line the
 * picture in a paragraph of its own. Numbered lines ("2. text") are ordinary
 * text, number as written, so the numbers survive blank lines and pictures
 * between them and the HTML reads like the plain text.
 */
export function textToHtml(body: string, images: InlineImage[]): string {
  const byName = new Map(images.map((each) => [each.name, each]));
  const out: string[] = [];
  const open: { run: Run | null } = { run: null };
  const flush = () => {
    if (open.run !== null) out.push(runHtml(open.run));
    open.run = null;
  };
  for (const line of body.split(/\r?\n/)) {
    const marker = MARKER_LINE.exec(line);
    if (marker !== null || line.trim() === "") {
      flush();
      const image = byName.get(marker?.[1] ?? "");
      if (image !== undefined) out.push(`<p>${imageTag(image)}</p>`);
      continue;
    }
    const { kind, text } = classify(line);
    if (open.run?.kind !== kind) {
      flush();
      open.run = { kind, items: [] };
    }
    open.run.items.push(text);
  }
  flush();
  return out.join("\n");
}

/** A Markdown table's delimiter row: `|---|:--:|`, `--- | ---`. */
const TABLE_DELIMITER = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/;

/** Whether a plain body holds a Markdown pipe table, which no mail reader draws. */
export function hasMarkdownTable(body: string): boolean {
  return body.split(/\r?\n/).some((line) => TABLE_DELIMITER.test(line));
}

/** Bold `**x**` or `__x__`, a single `*x*` (no space inside its stars), a heading, a `[text](http…)` link. */
const MARKDOWN_SPANS = [
  /\*\*[^\s*][^\n]*?\*\*/,
  /(?<![\w])__[^\s_][^\n]*?__(?!\w|\.\w|\()/,
  /(?<![*\w])\*[^\s*](?:[^\n*]*[^\s*])?\*(?![*\w])/,
  /^\s{0,3}#{1,6}\s+\S/,
  /\[[^\]\n]+\]\((?:https?|mailto):[^)\s]+\)/,
];

const snippet = (line: string, at: number): string => {
  const text = line.trim();
  if (text.length <= 60) return text;
  const start = Math.max(0, at - 20);
  return line.slice(start, start + 60).trim();
};

/** The first Markdown a plain body holds (trimmed, at most about 60 characters), or null. */
export function markdownInBody(body: string): string | null {
  for (const line of body.split(/\r?\n/)) {
    if (MARKER_LINE.test(line)) continue;
    if (TABLE_DELIMITER.test(line)) return snippet(line, 0);
    for (const span of MARKDOWN_SPANS) {
      const found = span.exec(line);
      if (found !== null) return snippet(line, found.index);
    }
  }
  return null;
}

/** Why a field holds Markdown; `htmlOption` is false for a field with no `html` beside it (a forward's note). */
export const markdownRefusal = (found: string, field = "body", htmlOption = true): string => {
  const plain = `write \`${field}\` as the words alone (emphasis from the sentence, a heading as a line of its own, a link as the bare URL)`;
  const head = `Not done: \`${field}\` holds Markdown (\`${found}\`), which no mail client draws: the recipient would see the asterisks and brackets. A mail is plain text or HTML.`;
  if (!htmlOption) return `${head} Please ${plain}.`;
  return `${head} Either ${plain} (and no formatting), or pass the whole mail as HTML in \`html\` instead of \`body\` (<p>, <b>, <h3>, <a href>, <ul>, <table>, with [image:name] markers there if there are pictures): the tool makes the plain-text copy itself.`;
};

/** The names in the markers on a line of their own (`lines`) or anywhere in the text. */
function markerNames(text: string, onOwnLine: boolean): string[] {
  if (onOwnLine) {
    return text.split(/\r?\n/).flatMap((line) => MARKER_LINE.exec(line)?.[1] ?? []);
  }
  return [...text.matchAll(MARKER_ANY)].flatMap((found) => found[1] ?? []);
}

/** The image names the markers on a line of their own in `text` use, in order. */
export const markedImageNames = (text: string): string[] => markerNames(text, true);

/** Why the images and markers do not fit together, or null. */
function markerProblem(
  names: string[],
  bodyMarkers: string[],
  htmlMarkers: string[],
  htmlGiven: boolean,
): string | null {
  if (new Set(names).size !== names.length)
    return "Not done: two inline images have the same name.";
  for (const name of [...bodyMarkers, ...htmlMarkers]) {
    if (!names.includes(name)) {
      return `Not done: [image:${name}] names no inline image (the images are ${names.join(", ") || "none"}).`;
    }
  }
  const shown = htmlGiven ? htmlMarkers : bodyMarkers;
  const lost = names.find((name) => !shown.includes(name));
  if (lost === undefined) return null;
  return `Not done: inline image “${lost}” is never referenced: put [image:${lost}] ${
    htmlGiven ? "in the html" : "on a line of its own in the body"
  }.`;
}

/**
 * The plain text, the HTML and the identified images of a mail, or why the
 * markers do not match the images; null when the mail has neither images nor
 * html and goes out as plain text alone.
 */
export function richBody(body: string, html: string, files: ImageFile[]): RichMail | string | null {
  const htmlGiven = html.trim() !== "";
  const bodyMarkers = htmlGiven ? [] : markerNames(body, true);
  if (files.length === 0 && !htmlGiven && bodyMarkers.length === 0) return null;
  const names = files.map((each) => each.name);
  const problem = markerProblem(names, bodyMarkers, markerNames(html, false), htmlGiven);
  if (problem !== null) return problem;
  const images = files.map((each) => ({ ...each, id: newImageId() }));
  const byName = new Map(images.map((each) => [each.name, each]));
  if (!htmlGiven) {
    const text = body
      .split(/\r?\n/)
      .map((line) => {
        const marker = MARKER_LINE.exec(line);
        return marker === null ? line : `[image: ${marker[1]}]`;
      })
      .join("\n");
    return { text, html: styledMail(textToHtml(body, images)), images };
  }
  // With `html` the mail is the html: its plain copy is made from it, and `body` is not read.
  const withImages = styledMail(html).replace(MARKER_ANY, (_, name: string) => {
    const image = byName.get(name);
    return image === undefined ? "" : imageTag(image);
  });
  return { text: mailText(withImages), html: withImages, images };
}
