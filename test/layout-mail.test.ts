import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { composeTools } from "../compose-tools";
import { markdownRefusal } from "../mail-html";
import { mailText, styledMail } from "../mail-layout";
import { htmlToText, readMessage } from "../mime";
import { PNG_BYTES } from "./fake-gmail";
import { withNames } from "./name-mail";
import { type Payload, parseRaw } from "./parse-raw";
import { webpBytes } from "./pictures";
import { world } from "./world";

let temp = "";
let stop: (() => void) | undefined;
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), "gmail-layout-"));
});
afterEach(async () => {
  stop?.();
  await rm(temp, { recursive: true, force: true });
});

function started(options: Parameters<typeof world>[0] = {}) {
  const w = world(options);
  stop = w.stop;
  return w;
}

type World = ReturnType<typeof started>;

const TABLE =
  '<table><tr><th>Voucher</th><th align="right">Amount</th></tr><tr><td>A212</td><td align="right">4,980 kr</td></tr></table>';
const HTML = `<p>Here is the list:</p>${TABLE}<p>Thanks</p>`;
const MAIL = {
  to: "ada@example.com",
  subject: "List",
  not_names: ["List", "Here", "Thanks", "Voucher", "Amount"],
};

const text = (part: Payload): string =>
  Buffer.from(part.body.data ?? "", "base64url")
    .toString("utf8")
    .replace(/\r\n/g, "\n");

const lastDraft = (w: World) => {
  const drafts = [...w.gmail.drafts.values()];
  return parseRaw(drafts[drafts.length - 1]?.message.raw ?? "", true);
};

/** Nothing reached the reader or the mailbox. */
function untouched(w: World): void {
  expect(w.confirms).toEqual([]);
  expect(w.writes()).toEqual([]);
  expect(w.gmail.sent).toEqual([]);
  expect(w.gmail.drafts.size).toBe(0);
}

const CALLS: [string, Record<string, unknown>][] = [
  ["gmail_send", MAIL],
  ["gmail_new_draft", MAIL],
  ["gmail_reply", { thread_id: "t1", not_names: MAIL.not_names }],
  ["gmail_draft_reply", { thread_id: "t1", not_names: MAIL.not_names }],
];

test("no tool with html requires body in its schema; each takes body or html", () => {
  for (const [name] of CALLS) {
    const tool = composeTools(() => null).find((each) => each.name === name);
    const schema = tool?.inputSchema as { required: string[]; properties: Record<string, unknown> };
    expect(schema.required).not.toContain("body");
    expect(schema.required).not.toContain("html");
    expect(Object.keys(schema.properties)).toEqual(expect.arrayContaining(["body", "html"]));
    expect(tool?.description).not.toContain("webp");
  }
});

test("a html-only draft is multipart/alternative: text/plain first, the styled text/html last", async () => {
  const w = started();
  const answer = await w.call("gmail_new_draft", { ...MAIL, html: HTML });
  expect(answer).toStartWith("Draft r1 is in Gmail's Drafts");
  const root = lastDraft(w);
  expect(root.mimeType).toBe("multipart/alternative");
  expect(root.parts?.map((each) => each.mimeType)).toEqual(["text/plain", "text/html"]);
  const plain = text(root.parts?.[0] as Payload);
  expect(plain).toBe("Here is the list:\n\nVoucher | Amount\nA212 | 4,980 kr\n\nThanks");
  expect(plain).not.toContain("<");
  const html = text(root.parts?.[1] as Payload);
  expect(html).toBe(styledMail(HTML));
  expect(html).toContain('<p style="margin:0px 0 12px 0;');
  expect(html).toContain("border:1px solid #808080");
  // The card shows the same plain copy and the same HTML.
  expect(w.confirms[0]?.spec.mail?.text).toBe(plain);
  expect(w.confirms[0]?.spec.mail?.html).toBe(html);
});

test("every tool with html takes it alone, with a reply or a new mail", async () => {
  for (const [name, args] of CALLS) {
    const w = started({ choose: "send" });
    const answer = await w.call(name, { ...args, to: "ada@example.com", html: HTML });
    expect(answer).not.toStartWith("Not done");
    const shown = w.chooses[0]?.spec.mail;
    expect(shown?.text).toContain("Voucher | Amount");
    expect(shown?.html).toBe(styledMail(HTML));
    w.stop();
  }
});

test("html wins when body is given too: the body is ignored and the plain copy comes from the html", async () => {
  const w = started();
  await w.call("gmail_new_draft", {
    ...MAIL,
    body: "Old plain **text** with a [link](https://x.example)",
    html: HTML,
  });
  const root = lastDraft(w);
  expect(text(root.parts?.[0] as Payload)).toBe(mailText(HTML));
  expect(w.confirms[0]?.spec.details).not.toContain("Old plain");
});

test("neither body nor html is refused clearly, before any card, by every tool", async () => {
  for (const [name, args] of CALLS) {
    const w = started();
    for (const extra of [{}, { html: "  " }, { body: " ", html: "" }]) {
      const answer = await w.call(name, { ...args, to: "ada@example.com", ...extra });
      expect(answer).toBe(
        "Not done: pass `body` (plain text) or `html` (a formatted mail), one of them.",
      );
    }
    untouched(w);
    w.stop();
  }
});

test("an html with no visible text is refused", async () => {
  const w = started();
  const answer = await w.call("gmail_send", { ...MAIL, html: "<p> </p><br>" });
  expect(answer).toBe("Not done: the `html` has no visible text.");
  untouched(w);
});

test("a table of five columns is refused before any card; four pass; a styled table passes", async () => {
  const row = (n: number) => `<tr>${"<td>x</td>".repeat(n)}</tr>`;
  const w = started();
  const wide = await w.call("gmail_new_draft", {
    ...MAIL,
    html: `<p>Hi</p><table>${row(5)}</table>`,
  });
  expect(wide).toStartWith("Not done: a table in `html` has 5 columns");
  untouched(w);
  const four = await w.call("gmail_new_draft", { ...MAIL, html: `<table>${row(4)}</table>` });
  expect(four).not.toStartWith("Not done");
  const own = await w.call("gmail_new_draft", {
    ...MAIL,
    html: `<table style="width:100%">${row(6)}</table>`,
  });
  expect(own).not.toStartWith("Not done");
});

test("body alone stays plain text; Markdown is refused with the either/or wording", async () => {
  const plain = started();
  await plain.call("gmail_new_draft", { ...MAIL, body: "Just words." });
  expect(lastDraft(plain).mimeType).toBe("text/plain");
  const w = started();
  const refused = await w.call("gmail_send", { ...MAIL, body: "a **bold** word" });
  expect(refused).toBe(markdownRefusal("a **bold** word"));
  expect(refused).toContain("Either");
  expect(refused).toContain("instead of `body`");
  expect(refused).not.toContain("keep `body`");
  untouched(w);
});

test("body with inline_images gets the same fixed style as html", async () => {
  const w = started();
  const path = join(temp, "one.png");
  await writeFile(path, PNG_BYTES);
  await w.call("gmail_new_draft", {
    ...MAIL,
    not_names: [...MAIL.not_names, "Look"],
    body: "Look:\n\n[image:one]\n\n- a\n- b",
    inline_images: [{ name: "one", path }],
  });
  const root = lastDraft(w);
  const html = text(root.parts?.[0]?.parts?.[1] as Payload);
  expect(html).toContain('<p style="margin:0px 0 12px 0;');
  expect(html).toContain('<ul style="margin:0px 0 12px 25px;');
  expect(html).toContain('<li style="margin:0 0 4px 0;');
  expect(html).toContain('<img src="cid:ii_');
});

test("html with a picture: the marker line is [image: name] in the plain copy and a picture in the HTML", async () => {
  const w = started();
  const path = join(temp, "shot.png");
  await writeFile(path, PNG_BYTES);
  await w.call("gmail_new_draft", {
    ...MAIL,
    html: "<p>Here is the list:</p><p>[image:shot]</p><p>Thanks</p>",
    inline_images: [{ name: "shot", path }],
  });
  const alternative = lastDraft(w).parts?.[0];
  expect(text(alternative?.parts?.[0] as Payload)).toBe(
    "Here is the list:\n\n[image: shot]\n\nThanks",
  );
  expect(text(alternative?.parts?.[1] as Payload)).toMatch(/<img src="cid:ii_[0-9a-f]{12}"/);
});

test("a webp inline picture is refused by name and by bytes, in every tool", async () => {
  const byName = join(temp, "shot.webp");
  const byBytes = join(temp, "shot.png");
  await writeFile(byName, webpBytes("VP8 ", 100, 100));
  await writeFile(byBytes, webpBytes("VP8L", 100, 100));
  for (const path of [byName, byBytes]) {
    const w = started();
    const answer = await w.call("gmail_new_draft", {
      ...MAIL,
      html: "<p>[image:shot]</p>",
      inline_images: [{ name: "shot", path }],
    });
    expect(answer).toBe(
      `Not done: ${path} is a webp picture, which classic Outlook cannot draw: convert it to PNG or JPEG and pass that file.`,
    );
    untouched(w);
    w.stop();
  }
});

test("the name check sees the html's visible text, and a missing body does not trip it", async () => {
  const w = started({ mailbox: withNames });
  const answer = await w.callAsIs("gmail_send", {
    to: "x@example.com",
    subject: "Hej",
    html: "<p>Hej <b>Goran</b>,</p>",
    names: [{ name: "Goran Persson", source: { kind: "mail", id: "t9" } }],
  });
  expect(answer).toContain('"Goran Persson" is not in mail t9');
  untouched(w);
  const ok = started({ mailbox: withNames, choose: "send" });
  const fine = await ok.callAsIs("gmail_send", {
    to: "x@example.com",
    subject: "Hej",
    html: "<p>Hej <b>Göran</b>,</p>",
    names: [{ name: "Göran Persson", source: { kind: "mail", id: "t9" } }],
  });
  expect(fine).toStartWith("The reader sent it: ");
});

test("htmlToText keeps table cells apart and decodes entities, like a sent mail's plain copy", () => {
  expect(htmlToText("<table><tr><td>A212</td><td>4,980 kr</td></tr></table>")).toBe(
    "A212 | 4,980 kr",
  );
  expect(htmlToText("<p>Tom &amp; Jerry &lt;3 &#233;t&eacute;</p><p>Next&nbsp;line</p>")).toBe(
    "Tom & Jerry <3 été\n\nNext line",
  );
});

test("htmlToText reads a big layout-table newsletter into lines, with no tags and no glued cells", () => {
  const cell = (n: number) =>
    `<td style="padding:0"><table role="presentation"><tr><td><a href="https://x.example/${n}"><img src="a.png" alt=""></a></td><td><h2>Item ${n}</h2><p>Text ${n}</p></td></tr></table></td>`;
  const html = `<html><head><title>T</title><style>td{color:red}</style></head><body><table>${Array.from({ length: 300 }, (_, n) => `<tr>${cell(n)}</tr>`).join("")}</table><p>Unsubscribe</p></body></html>`;
  const out = htmlToText(html);
  expect(out).not.toContain("<");
  expect(out).not.toContain("color:red");
  expect(out).toContain("Item 0");
  expect(out).toContain("Item 299");
  expect(out).toEndWith("Unsubscribe");
  expect(out).not.toContain("Item 0Text 0");
});

test("a message with only an HTML part reads with its cells apart", () => {
  const data = Buffer.from("<table><tr><td>A212</td><td>4,980 kr</td></tr></table>").toString(
    "base64url",
  );
  const mail = readMessage({
    partId: "",
    mimeType: "text/html",
    filename: "",
    headers: [],
    body: { size: 10, data, attachmentId: "" },
    parts: [],
  });
  expect(mail.text).toBe("A212 | 4,980 kr");
});

test("htmlToText keeps the body of a mail whose head is never closed", () => {
  const html =
    '<html><head><meta charset="utf-8"><title>T</title><style>p{color:red}</style><body><p>Hello</p></body></html>';
  expect(htmlToText(html)).toBe("Hello");
});
