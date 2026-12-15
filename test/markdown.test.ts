import { expect, test } from "bun:test";
import { markdownInBody, markdownRefusal, richBody } from "../mail-html";
import { mailContent } from "../outgoing";
import { world } from "./world";

test("gmail_forward refuses Markdown in note, naming note and offering no html", async () => {
  const w = world();
  try {
    const reply = await w.call("gmail_forward", {
      thread_id: "t1",
      to: "x@example.com",
      note: "see **x**",
    });
    expect(reply).toBe(markdownRefusal("see **x**", "note", false));
    expect(reply).toContain("`note` holds Markdown");
    expect(reply).not.toContain("`html`");
    expect(w.confirms).toHaveLength(0);
  } finally {
    w.stop();
  }
});

test("dunder names pass and a mailto link is Markdown", () => {
  expect(markdownInBody("edit __init__.py and __main__(x)")).toBeNull();
  expect(markdownInBody("write [me](mailto:a@example.com)")).toBe(
    "write [me](mailto:a@example.com)",
  );
});

test("markdownInBody finds each marker and quotes the snippet", () => {
  expect(markdownInBody("Hi, this is **bold** news")).toBe("Hi, this is **bold** news");
  expect(markdownInBody("a __bold__ word")).toBe("a __bold__ word");
  expect(markdownInBody("this is *italic* text")).toBe("this is *italic* text");
  expect(markdownInBody("Intro\n\n## Heading\ntext")).toBe("## Heading");
  expect(markdownInBody("see [the docs](https://example.com/x) now")).toBe(
    "see [the docs](https://example.com/x) now",
  );
  expect(markdownInBody("a | b\n--- | ---")).toBe("--- | ---");
  const found = markdownInBody(`${"word ".repeat(30)}**bold** ${"tail ".repeat(30)}`);
  expect(found?.length).toBeLessThanOrEqual(60);
  expect(found).toContain("**bold**");
});

test("markdownInBody lets plain text through", () => {
  expect(markdownInBody("Items:\n- one\n- two\n* three\n* four")).toBeNull();
  expect(markdownInBody("5 * 3 = 15 and 2 * 4 = 8")).toBeNull();
  expect(markdownInBody("see snake_case_name and my_var_x")).toBeNull();
  expect(markdownInBody("Look:\n[image:a]\n[image: b ]")).toBeNull();
  expect(markdownInBody("#1 priority, and #hashtag")).toBeNull();
  expect(markdownInBody("see [1] and (2) and https://example.com/a_b")).toBeNull();
});

test("markdownInBody catches the real case that showed asterisks", () => {
  expect(
    markdownInBody(
      "**Luncher och träffar med folk i nätverket** — de är precis det **Inte ett bolag** är till för.",
    ),
  ).toContain("**Luncher");
  expect(
    markdownInBody("Du hittar dem i *augur.artemisrec.com → Kalender*: de som behöver dig"),
  ).toContain("*augur.artemisrec.com → Kalender*");
});

test("markdownRefusal names the snippet and the two ways out", () => {
  const text = markdownRefusal("**x**");
  expect(text).toStartWith("Not done: `body` holds Markdown (`**x**`)");
  expect(text).toContain("`html`");
});

test("richBody, the path of a reader's own edit, never refuses Markdown", () => {
  const rich = richBody("a **bold** and *it* word\n|---|---|", "", []);
  expect(rich).toBeNull();
  const withHtml = richBody("a **bold** word", "<p>a <b>bold</b> word</p>", []);
  expect(typeof withHtml === "object" && withHtml?.text).toBe("a bold word");
});

test("mailContent refuses Markdown in body without html and lets it through with html", async () => {
  const body = "a **bold** word";
  const refused = await mailContent({}, body);
  expect(refused).toBe(markdownRefusal("a **bold** word"));
  const ok = await mailContent({ html: "<p>a <b>bold</b> word</p>" }, body);
  expect(typeof ok === "object" && ok.text).toBe("a bold word");
});
