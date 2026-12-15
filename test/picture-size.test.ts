import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pictureSize } from "../image-size";
import { MAIL_PICTURE_WIDTH } from "../mail-html";
import { decodeBase64url } from "../mime";
import { type Payload, parseRaw } from "./parse-raw";
import { gifBytes, jpegBytes, pngBytes, webpBytes } from "./pictures";
import { world } from "./world";

let temp = "";
let stop: (() => void) | undefined;
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), "gmail-size-"));
});
afterEach(async () => {
  stop?.();
  stop = undefined;
  await rm(temp, { recursive: true, force: true });
});

function started(options: Parameters<typeof world>[0] = {}) {
  const w = world(options);
  stop = w.stop;
  return w;
}

const MAIL = { to: "x@example.com", subject: "Pics", not_names: ["Pics", "Look"] };

async function picture(name: string, bytes: Uint8Array, ext = "png") {
  const path = join(temp, `${name}.${ext}`);
  await writeFile(path, bytes);
  return { name, path };
}

/** The text/html part of a raw mail, found at any depth. */
function htmlOf(part: Payload): string | null {
  if (part.mimeType === "text/html") {
    return decodeBase64url(part.body.data ?? "").replace(/\r\n/g, "\n");
  }
  for (const each of part.parts ?? []) {
    const found = htmlOf(each);
    if (found !== null) return found;
  }
  return null;
}

/** The html of what the fake Gmail was given. */
function sentHtml(w: ReturnType<typeof started>): string {
  const raw = w.gmail.sent[0]?.raw ?? w.gmail.drafts.get("r1")?.message.raw ?? "";
  return htmlOf(parseRaw(raw, true)) ?? "";
}

/** The `width="…"` of every picture tag, in order. */
const widths = (html: string): string[] =>
  [...html.matchAll(/<img [^>]*?width="(\d+)"/g)].map((found) => found[1] ?? "");

const tag = (width: number) =>
  new RegExp(
    `<img src="cid:ii_[0-9a-f]{12}" alt="[^"]*" width="${width}" style="width:${width}px;max-width:100%;height:auto">`,
  );

async function draftWith(bytes: Uint8Array, ext = "png", html?: string) {
  const w = started();
  const shot = await picture("shot", bytes, ext);
  const answer = await w.call("gmail_new_draft", {
    ...MAIL,
    body: "Look:\n\n[image:shot]",
    ...(html === undefined ? {} : { html }),
    inline_images: [shot],
  });
  return { w, answer, html: sentHtml(w) };
}

test("a 1845 px screenshot is shown 680 px wide, with the attribute and the CSS", async () => {
  const { html } = await draftWith(pngBytes(1845, 530));
  expect(html).toMatch(tag(680));
  expect(MAIL_PICTURE_WIDTH).toBe(680);
  expect(html).not.toContain("height=");
});

test("a small picture is not enlarged", async () => {
  const { html } = await draftWith(pngBytes(300, 200));
  expect(html).toMatch(tag(300));
});

test("jpeg: over and under the cap, and an EXIF turn counts as the displayed width", async () => {
  expect((await draftWith(jpegBytes(2000, 900), "jpg")).html).toMatch(tag(680));
  expect((await draftWith(jpegBytes(400, 900), "jpg")).html).toMatch(tag(400));
  // 1200 wide, 500 high, turned by 6: displayed 500 wide.
  for (const little of [true, false]) {
    const turned = jpegBytes(1200, 500, { orientation: 6, little });
    expect((await draftWith(turned, "jpeg")).html).toMatch(tag(500));
  }
  // Orientation 1 does not swap.
  expect(
    (await draftWith(jpegBytes(1200, 500, { orientation: 1, little: true }), "jpg")).html,
  ).toMatch(tag(680));
});

test("a gif is measured", async () => {
  expect((await draftWith(gifBytes(320, 100), "gif")).html).toMatch(tag(320));
});

test("a webp is refused as an inline picture, by its name and by its bytes, before any card", async () => {
  for (const ext of ["webp", "png"]) {
    const { w, answer } = await draftWith(webpBytes("VP8 ", 1000, 300), ext);
    expect(answer).toContain("is a webp picture, which classic Outlook cannot draw");
    expect(answer).toContain("convert it to PNG or JPEG");
    expect(w.confirms).toEqual([]);
    expect(w.writes()).toEqual([]);
  }
});

test("a file is judged by its bytes, not its extension", async () => {
  expect((await draftWith(gifBytes(320, 100), "png")).html).toMatch(tag(320));
});

test("markers in html get the same size, and the card is given the html that goes out", async () => {
  const { w, html } = await draftWith(pngBytes(1845, 530), "png", "<h1>Hi</h1>[image:shot]");
  expect(html).toMatch(tag(680));
  expect(w.confirms[0]?.spec.mail?.html).toBe(html);
});

test("a plain body's card html equals the sent one", async () => {
  const { w, html } = await draftWith(pngBytes(1845, 530));
  expect(w.confirms[0]?.spec.mail?.html).toBe(html);
});

const reader =
  (change: (text: string) => string, subject?: string) =>
  async (spec: { mail: { subject: string; text: string } }) => ({
    choice: "send" as const,
    subject: subject ?? spec.mail.subject,
    text: change(spec.mail.text),
  });

test("a card whose text the reader edited keeps the size, also after one picture was removed", async () => {
  const w = started({ edit: reader((text) => `${text}\nPS`) });
  const big = await picture("big", pngBytes(1845, 530));
  const small = await picture("small", pngBytes(300, 100));
  await w.call("gmail_send", {
    ...MAIL,
    body: "Look:\n[image:big]\n[image:small]",
    inline_images: [big, small],
  });
  expect(widths(sentHtml(w))).toEqual(["680", "300"]);
  w.stop();
  const w2 = started({ edit: reader((text) => text.replace("[image: big]", "")) });
  await w2.call("gmail_send", {
    ...MAIL,
    body: "Look:\n[image:big]\n[image:small]",
    inline_images: [big, small],
  });
  expect(widths(sentHtml(w2))).toEqual(["300"]);
});

test("a subject-only edit keeps the size", async () => {
  const w = started({ edit: reader((text) => text, "Only the subject") });
  const shot = await picture("shot", pngBytes(1845, 530));
  await w.call("gmail_send", {
    ...MAIL,
    body: "x",
    html: "<p>own</p>[image:shot]",
    inline_images: [shot],
  });
  expect(sentHtml(w)).toMatch(tag(680));
});

test("a damaged file is refused before any card, and nothing is written", async () => {
  const w = started();
  const cut = pngBytes(100, 100).subarray(0, 20);
  const garbage = await picture("garbage", new TextEncoder().encode("not a picture at all"));
  const truncated = await picture("cut", cut);
  const zero = await picture("zero", pngBytes(0, 10));
  for (const bad of [garbage, truncated, zero]) {
    const answer = await w.call("gmail_new_draft", {
      ...MAIL,
      body: "[image:x]",
      inline_images: [{ ...bad, name: "x" }],
    });
    expect(answer).toBe(
      `Not done: ${bad.path} is not a picture a mail client can draw (damaged, or not really a png, jpeg or gif).`,
    );
  }
  expect(w.confirms).toEqual([]);
  expect(w.writes()).toEqual([]);
});

test("pictureSize is null below the end of each format's size fields and a size from there on", () => {
  const jpeg = jpegBytes(50, 60, { orientation: 6, little: false });
  let frame = 0;
  while (jpeg[frame] !== 0xff || jpeg[frame + 1] !== 0xc0) frame++;
  const samples: [Uint8Array, number][] = [
    [pngBytes(50, 60), 24],
    [gifBytes(50, 60), 10],
    [jpeg, frame + 13],
    [webpBytes("VP8 ", 50, 60), 30],
    [webpBytes("VP8L", 50, 60), 25],
    [webpBytes("VP8X", 50, 60), 30],
  ];
  for (const [sample, needed] of samples) {
    for (let length = 0; length <= sample.length; length++) {
      const size = pictureSize(sample.subarray(0, length));
      if (length < needed) expect(size).toBeNull();
      else expect(size).not.toBeNull();
    }
  }
  expect(pictureSize(jpegBytes(50, 60, { orientation: 6, little: true }))).toEqual({
    width: 60,
    height: 50,
  });
  expect(pictureSize(new Uint8Array([0xff, 0xd8, 0xff, 0xff, 0xff, 0xff, 0xff]))).toBeNull();
  expect(pictureSize(new Uint8Array(0))).toBeNull();
});
