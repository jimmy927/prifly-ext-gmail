import { expect, test } from "bun:test";
import type { GmailClient } from "../gmail";
import type { GmailMessage, Part } from "../gmail-types";
import { parseNameArgs } from "../name-args";
import { capitalisedWords } from "../name-words";
import { checkMailNames, ownText } from "../names";
import { b64 } from "./fake-gmail";

const SELF = "me@example.com";

const part = (headers: Record<string, string>, body: string, mimeType = "text/plain"): Part => ({
  partId: "0",
  mimeType,
  filename: "",
  headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
  body: { size: body.length, data: b64(body), attachmentId: "" },
  parts: [],
});

const message = (id: string, from: string, body: string, to = ""): GmailMessage => ({
  id,
  threadId: "t",
  labelIds: ["INBOX"],
  historyId: "1",
  payload: part({ From: from, ...(to === "" ? {} : { To: to }) }, body),
});

/** A client that knows these messages, each as its own thread. */
const clientWith = (...messages: GmailMessage[]): GmailClient =>
  ({
    thread: async (id: string) => {
      const found = messages.filter((each) => each.id === id);
      return found.length === 0
        ? { ok: false, kind: "http", account: SELF, status: 404, body: "" }
        : { ok: true, value: { id, messages: found } };
    },
    message: async (id: string) => {
      const found = messages.find((each) => each.id === id);
      return found === undefined
        ? { ok: false, kind: "http", account: SELF, status: 404, body: "" }
        : { ok: true, value: found };
    },
  }) as unknown as GmailClient;

const check = (client: GmailClient, body: string, names: unknown) =>
  checkMailNames(client, SELF, { names }, { body, people: [] });

const source = (id: string) => ({ kind: "mail", id });

test("whole words, case-insensitive, diacritics significant", async () => {
  const client = clientWith(message("a", "André Göransson <a@example.com>", "x"));
  const ok = (name: string, body: string) => check(client, body, [{ name, source: source("a") }]);
  expect(await ok("André Göransson", "Hej André")).toBeNull();
  expect(await ok("andré göransson", "Hej André")).toBeNull();
  expect(await ok("Andre", "Hej Andre")).toContain('"Andre" is not in mail a');
  expect(await ok("Andre", "Hej Andre")).toContain('"André"');
  expect(await ok("Goransson", "Hej Goransson")).toContain('"Göransson"');
  // A prefix of a word is not the word.
  expect(await ok("And", "Hej And")).toContain('"And" is not in mail a');
  // NFC: a decomposed name matches the composed one.
  expect(await ok("André", "Hej André")).toBeNull();
});

test("a full name is adjacent words or Surname, First; hyphens and apostrophes stay inside names", async () => {
  const client = clientWith(
    message("a", '"Ek, Kerstin" <k@example.com>', "Anna-Lena O'Brien is on it. Anna and Ek."),
  );
  const ok = (name: string) => check(client, `Hej ${name}`, [{ name, source: source("a") }]);
  expect(await ok("Kerstin Ek")).toBeNull();
  expect(await ok("Ek Kerstin")).toContain("is not written as one name");
  expect(await ok("Anna-Lena O'Brien")).toBeNull();
  expect(await ok("Anna Lena")).toContain('"Anna Lena" is not');
  expect(await ok("Anna Ek")).toContain("is not written as one name");
});

test("a mail the reader wrote gives only its From name; a quoted line and history give nothing", async () => {
  const own = message(
    "own",
    `Jimmy Reader <${SELF}>`,
    "Hello Maryam Berg",
    "Maryam Berg <m@example.com>",
  );
  const quoting = message(
    "quoting",
    "Dana <d@example.com>",
    "Thanks.\n> Hello Maryam Berg\n\nOn Mon, 5 Oct 2026, Jimmy wrote:\nHello Maryam Berg",
  );
  const client = clientWith(own, quoting);
  const named = (id: string, name: string) =>
    check(client, `Hej ${name}`, [{ name, source: source(id) }]);
  expect(await named("own", "Jimmy Reader")).toBeNull();
  expect(await named("own", "Maryam Berg")).toContain("is not in mail own");
  expect(await named("quoting", "Maryam Berg")).toContain("is not in mail quoting");
  expect(await named("quoting", "Dana")).toBeNull();
});

test("a source that cannot be read is refused", async () => {
  const answer = await check(clientWith(), "Hej Anna", [{ name: "Anna", source: source("zz") }]);
  expect(answer).toContain("mail source zz");
  expect(answer).toContain("could not be read");
});

test("ownText drops quoted lines and everything after an attribution line", () => {
  expect(ownText("Hi\n> quoted\nBye")).toBe("Hi\nBye");
  expect(ownText("Hi\nOn Mon, 5 Oct 2026 at 09:00, Ada\n<a@example.com> wrote:\n> x")).toBe("Hi");
  expect(ownText("Hej\nDen mån 5 okt skrev Ada:\nHej Anna")).toBe("Hej");
  expect(ownText("Hallo\nAm 5. Okt. schrieb Ada:\nHallo Anna")).toBe("Hallo");
  expect(ownText("Hi\n-----Original Message-----\nFrom: A")).toBe("Hi");
  expect(ownText("Hi\nFrom: A\nSent: Monday\nTo: B")).toBe("Hi");
});

test("capitalisedWords: greeting names and sentence starts are found, function words and noise skipped", () => {
  expect(capitalisedWords("Hej Anna,\n\nMaryam sa det. Tack, Kalle")).toEqual([
    "Anna",
    "Maryam",
    "Kalle",
  ]);
  expect(capitalisedWords("Dear Anna,\nBest Regards, Bob")).toEqual(["Anna", "Bob"]);
  expect(capitalisedWords("Guten Morgen Herr Müller")).toEqual(["Herr", "Müller"]);
  expect(
    capitalisedWords(
      "On Monday and Tuesday in March, see https://X.com/Anna, mail Bo@x.se, PDF, A4 and [image:Anna] Måndag Dezember",
    ),
  ).toEqual([]);
  // Mid-sentence capitals count; lowercase words do not.
  expect(capitalisedWords("we met anna and Peter")).toEqual(["Peter"]);
  expect(capitalisedWords("Anna-Lena och O'Brien")).toEqual(["Anna-Lena", "O'Brien"]);
});

test("capitalisedWords in a display name checks every capitalised word, acronyms too", () => {
  expect(capitalisedWords("Hej ANNA SVENSSON", true)).toEqual(["Hej", "ANNA", "SVENSSON"]);
  expect(capitalisedWords("ANNA SVENSSON")).toEqual([]);
});

test("a genitive ending is covered, and a name close to a given one is pointed out", async () => {
  const client = clientWith();
  const names = [{ name: "Göran", source: { kind: "reader" } }];
  expect(await check(client, "Hej Görans, Göran's och Görans'", names)).toBeNull();
  expect(await check(client, "Hej Goran", names)).toContain('close to "göran"');
});

test("parseNameArgs reads every entry and names every malformed one", () => {
  expect(
    parseNameArgs({
      names: [
        { name: " Anna Sol ", source: { kind: "mail", id: " t1 " } },
        { name: "Eva", source: { kind: "other", where: "LinkedIn profile of Eva" } },
        { name: "Ola", source: { kind: "reader" } },
      ],
      not_names: ["Acme"],
    }),
  ).toEqual({
    entries: [
      { name: "Anna Sol", source: { kind: "mail", id: "t1" } },
      { name: "Eva", source: { kind: "other", where: "LinkedIn profile of Eva" } },
      { name: "Ola", source: { kind: "reader" } },
    ],
    notNames: ["Acme"],
  });
  expect(parseNameArgs({})).toContain("`names` is required");
  expect(parseNameArgs({ names: "Anna" })).toContain("`names` is required");
  const bad = parseNameArgs({
    names: [
      null,
      { name: "A" },
      { name: "B", source: { kind: "web" } },
      { name: "C", source: { kind: "other", where: "" } },
    ],
    not_names: [1],
  });
  expect(bad).toContain("names[0] is not an object");
  expect(bad).toContain("names[1] (A) has no source");
  expect(bad).toContain('names[2] (B): source.kind must be "mail", "other" or "reader"');
  expect(bad).toContain('names[3] (C): an "other" source needs `where`');
  expect(bad).toContain("`not_names` must be an array of strings");
});

test("English contractions are no names, but Anna's and O'Brien still are found", () => {
  for (const apostrophe of ["'", "\u2019"]) {
    const text = `Hello,\nI${apostrophe}ll send it tomorrow, and I${apostrophe}m free. It${apostrophe}s fine. We${apostrophe}re set. Don${apostrophe}t worry. Here${apostrophe}s the plan. Also I${apostrophe}d like Anna${apostrophe}s help and O${apostrophe}Brien${apostrophe}s too.`;
    expect(capitalisedWords(text).map((each) => each.replaceAll("\u2019", "'"))).toEqual([
      "Anna's",
      "O'Brien's",
    ]);
  }
  // A name that is a function word is still caught after a greeting.
  expect(capitalisedWords("Hi Will,\nHej Can")).toEqual(["Will", "Can"]);
});
