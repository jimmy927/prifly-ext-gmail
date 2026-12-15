import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { styledMail } from "../mail-layout";
import { decodeBase64url, headerValue, htmlToText } from "../mime";
import { PNG_BYTES } from "./fake-gmail";
import { type Payload, parseRaw } from "./parse-raw";
import { world } from "./world";

let temp = "";
let stop: (() => void) | undefined;
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), "gmail-edit-html-"));
});
afterEach(async () => {
  stop?.();
  stop = undefined;
  await rm(temp, { recursive: true, force: true });
});

type Card = { subject: string; text: string; html?: string; images?: { id: string }[] };
type Answer = { choice: "draft" | "send"; subject: string; text: string; html?: string };

/** A prifly with the editable card and, unless `html` is false, its HTML feature. */
function started(edit: (card: Card) => Partial<Answer>, withHtmlFeature = true) {
  const w = world({
    edit: async (spec) => {
      const card = spec.mail as Card;
      return { choice: "send", subject: card.subject, text: card.text, ...edit(card) };
    },
    extend: (api) => {
      if (withHtmlFeature)
        Object.assign(api, { features: [...(api.features ?? []), "choose-mail-edit-html"] });
    },
  });
  stop = w.stop;
  return w;
}

const TABLE = "<table><tr><td>Mon</td><td>9</td></tr><tr><td>Tue</td><td>10</td></tr></table>";
const ARGS = {
  to: "x@example.com",
  subject: "Plan",
  not_names: ["Plan", "Session", "Table"],
  body: "Plan: Mon 9, Tue 10",
};

const textOf = (part: Payload): string =>
  decodeBase64url(part.body.data ?? "").replace(/\r\n/g, "\n");

function written(w: ReturnType<typeof started>): Payload {
  const raw = w.gmail.sent[0]?.raw;
  if (raw === undefined) throw new Error("Nothing was sent");
  return parseRaw(raw, true);
}

/** The text/plain and text/html parts of a mail, wherever they sit. */
function bodies(part: Payload): { plain: string; html: string } {
  const out = { plain: "", html: "" };
  const walk = (each: Payload) => {
    if (each.mimeType === "text/plain") out.plain = textOf(each);
    if (each.mimeType === "text/html") out.html = textOf(each);
    for (const sub of each.parts ?? []) walk(sub);
  };
  walk(part);
  return out;
}

const mimeTypes = (part: Payload): string[] => [
  part.mimeType,
  ...(part.parts ?? []).flatMap(mimeTypes),
];

test("one table cell changed leaves the table in the mail's text/html part", async () => {
  const edited = TABLE.replace("<td>10</td>", "<td>11</td>");
  const w = started(() => ({ html: edited }));
  const answer = await w.call("gmail_send", { ...ARGS, html: TABLE });
  const mail = written(w);
  const { plain, html } = bodies(mail);
  expect(html).toBe(edited);
  expect(plain).toBe(htmlToText(edited));
  expect(answer).toContain(`Final text:\n${htmlToText(edited)}`);
  expect(answer).toContain("formatting");
  expect(answer).toContain("Final subject: “Plan”.");
});

test("editHtml is passed with the feature for an HTML mail only", async () => {
  const withFeature = started(() => ({}));
  await withFeature.call("gmail_send", { ...ARGS, html: TABLE });
  const first: object = withFeature.chooses[0]?.spec.mail ?? {};
  expect("editHtml" in first && first.editHtml).toBe(true);
  await withFeature.call("gmail_send", ARGS);
  expect("editHtml" in (withFeature.chooses[1]?.spec.mail ?? {})).toBe(false);
  withFeature.stop();
  const without = started(() => ({}), false);
  await without.call("gmail_send", { ...ARGS, html: TABLE });
  expect("editHtml" in (without.chooses[0]?.spec.mail ?? {})).toBe(false);
});

test("a host that ignores editHtml answers changed text without html: the mail is rebuilt from it", async () => {
  const w = started(() => ({ text: "Edited text" }));
  await w.call("gmail_send", { ...ARGS, html: TABLE });
  const mail = written(w);
  expect(mail.mimeType).toBe("text/plain");
  expect(textOf(mail)).toBe("Edited text");
});

test("the card is given the HTML and the edit's subject is kept", async () => {
  const w = started(() => ({ subject: "New plan", html: `${TABLE}<p>PS</p>` }));
  const answer = await w.call("gmail_send", { ...ARGS, html: TABLE });
  expect(w.chooses[0]?.spec.mail?.html).toBe(styledMail(TABLE));
  expect(headerValue(written(w).headers, "Subject")).toBe("New plan");
  expect(answer).toContain("Final subject: “New plan”.");
  expect(bodies(written(w)).html).toBe(`${TABLE}<p>PS</p>`);
});

async function twoPictures() {
  const [a, b] = [join(temp, "a.png"), join(temp, "b.png")] as [string, string];
  await writeFile(a, PNG_BYTES);
  await writeFile(b, PNG_BYTES);
  return {
    ...ARGS,
    html: `${TABLE}[image:a][image:b]`,
    inline_images: [
      { name: "a", path: a },
      { name: "b", path: b },
    ],
  };
}

test("a picture whose cid: is gone is dropped from the mail, the other stays", async () => {
  const w = started((card) => {
    const [keep, drop] = card.images ?? [];
    const html = (card.html ?? "").replace(/<img[^>]*cid:[^>]*>/g, (tag) =>
      tag.includes(drop?.id ?? "?") ? "" : tag,
    );
    expect(keep?.id).toBeDefined();
    return { html };
  });
  await w.call("gmail_send", await twoPictures());
  const mail = written(w);
  const images = (function find(part: Payload): Payload[] {
    return [part, ...(part.parts ?? []).flatMap(find)].filter((p) => p.mimeType === "image/png");
  })(mail);
  expect(images.length).toBe(1);
  const { html } = bodies(mail);
  expect(html.match(/cid:/g)?.length).toBe(1);
  expect(html).toContain(`cid:${w.chooses[0]?.spec.mail?.images?.[0]?.id}`);
  expect(html).toContain("<table style=");
});

test("every picture removed leaves an HTML mail without a related part", async () => {
  const w = started((card) => ({ html: (card.html ?? "").replace(/<img[^>]*>/g, "") }));
  await w.call("gmail_send", await twoPictures());
  expect(mimeTypes(written(w))).toEqual(["multipart/alternative", "text/plain", "text/html"]);
});

test("a cid: naming no proposed picture is refused, with nothing written", async () => {
  const w = started(() => ({ html: `${TABLE}<img src="cid:ii_ghost">` }));
  const answer = await w.call("gmail_send", { ...ARGS, html: TABLE });
  expect(answer).toStartWith("Not done:");
  expect(answer).toContain("cid:ii_ghost");
  expect(w.writes()).toEqual([]);
});

test("an HTML with no visible text and no picture is refused as an emptied body", async () => {
  const w = started(() => ({ html: "<div> <br></div>" }));
  expect(await w.call("gmail_send", { ...ARGS, html: TABLE })).toStartWith(
    "Not done: the reader emptied",
  );
  expect(w.writes()).toEqual([]);
});

test("the old prifly path is unchanged: html is ignored without the feature and the text rebuilds the mail", async () => {
  const w = started(() => ({ text: "Edited by the reader.", html: "<p>ignored</p>" }), false);
  const answer = await w.call("gmail_send", ARGS);
  const mail = written(w);
  expect(textOf(mail)).toBe("Edited by the reader.");
  expect(mail.mimeType).toBe("text/plain");
  expect(answer).toContain("Final text:\nEdited by the reader.");
  expect(answer).not.toContain("formatting");
});

test("an unchanged answer without html goes out as the session wrote it", async () => {
  const w = started(() => ({}));
  const answer = await w.call("gmail_send", { ...ARGS, html: TABLE });
  expect(bodies(written(w)).html).toBe(styledMail(TABLE));
  expect(answer).not.toContain("edited");
});

test("a forward's plain note is unaffected by the HTML feature", async () => {
  const w = started(() => ({ text: "New note" }));
  await w.call("gmail_forward", { thread_id: "t1", to: "x@example.com", note: "FYI" });
  expect(textOf(written(w))).toStartWith("New note\n\n---------- Forwarded message");
});
