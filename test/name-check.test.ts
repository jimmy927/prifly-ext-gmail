import { afterEach, expect, test } from "bun:test";
import { withNames } from "./name-mail";
import { world } from "./world";

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
});

function started(options: Parameters<typeof world>[0] = {}) {
  const w = world({ mailbox: withNames, ...options });
  stop = w.stop;
  return w;
}

/** The text of a plain mail as the fake Gmail was given it: its raw, decoded, and its base64 body decoded. */
const bodyOf = (raw: string | undefined): string => {
  const mail = Buffer.from(raw ?? "", "base64url").toString("utf8");
  return Buffer.from(
    mail.split("\r\n\r\n").slice(1).join("").replace(/\r\n/g, ""),
    "base64",
  ).toString("utf8");
};

type Entry = { name: string; source: Record<string, unknown> };
const mail = (id: string): Entry["source"] => ({ kind: "mail", id });
const named = (name: string, id: string): Entry => ({ name, source: mail(id) });
const asked = (name: string): Entry => ({ name, source: { kind: "reader" } });

/** The five tools that propose a mail, each given `text` as what the session wrote. */
const TOOLS: [string, (text: string) => Record<string, unknown>][] = [
  ["gmail_send", (body) => ({ to: "x@example.com", subject: "Hej", body })],
  ["gmail_new_draft", (body) => ({ to: "x@example.com", subject: "Hej", body })],
  ["gmail_reply", (body) => ({ thread_id: "t1", body })],
  ["gmail_draft_reply", (body) => ({ thread_id: "t1", body })],
  ["gmail_forward", (note) => ({ thread_id: "t1", to: "x@example.com", note })],
];

/** The tools whose mail is a new one, which has nothing answered to read names from. */
const NEW = ["gmail_send", "gmail_new_draft"];

type World = ReturnType<typeof started>;

/** Nothing reached the reader or the mailbox. */
function untouched(w: World): void {
  expect(w.confirms).toEqual([]);
  expect(w.chooses).toEqual([]);
  expect(w.writes()).toEqual([]);
  expect(w.gmail.sent).toEqual([]);
  expect(w.gmail.drafts.size).toBe(0);
}

/** A card was shown, once, and the answer is not a refusal. */
function shown(w: World, answer: string): void {
  expect(answer).not.toStartWith("Not done");
  expect(w.confirms.length + w.chooses.length).toBe(1);
}

for (const [tool, args] of TOOLS) {
  const call = (w: World, text: string, extra: Record<string, unknown>) =>
    w.callAsIs(tool, { ...args(text), ...extra });

  test(`${tool}: a misspelled name is refused with the close spelling, and no card appears`, async () => {
    const w = started();
    const answer = await call(w, "Hej Goran,\nSee you.", { names: [named("Goran Persson", "t9")] });
    expect(answer).toStartWith("Not done: ");
    expect(answer).toContain('"Goran Persson" is not in mail t9');
    expect(answer).toContain('"Göran"');
    expect(answer).toContain("candidate to check");
    untouched(w);
  });

  test(`${tool}: a name with a source in the mailbox gets its card, unchanged`, async () => {
    const w = started({ choose: "send" });
    const answer = await call(w, "Hej Göran,\nSee you.", {
      names: [named("Göran Persson", "t9")],
    });
    expect(answer).toStartWith("The reader sent it: ");
    expect(w.chooses.length).toBe(1);
    expect(w.chooses[0]?.spec.mail?.text).toBe("Hej Göran,\nSee you.");
  });

  test(`${tool}: names is required, and a malformed entry is named`, async () => {
    const w = started();
    expect(await w.callAsIs(tool, args("Hello"))).toStartWith("Not done: `names` is required");
    const bad = await call(w, "Hello", {
      names: ["Anna", { name: "", source: mail("t9") }, { name: "Eva", source: { kind: "mail" } }],
      not_names: "Acme",
    });
    expect(bad).toContain("names[0] is not an object");
    expect(bad).toContain("names[1] has no name");
    expect(bad).toContain("names[2] (Eva): a mail source needs the thread or message id");
    expect(bad).toContain("`not_names` must be an array of strings");
    untouched(w);
  });

  test(`${tool}: "other" without where is refused, with where it passes`, async () => {
    const w = started();
    const without = await call(w, "Hej Kalle,", {
      names: [{ name: "Kalle", source: { kind: "other" } }],
    });
    expect(without).toContain('an "other" source needs `where`');
    untouched(w);
    const blank = await call(w, "Hej Kalle,", {
      names: [{ name: "Kalle", source: { kind: "other", where: "  " } }],
    });
    expect(blank).toContain('an "other" source needs `where`');
    const given = await call(w, "Hej Kalle,", {
      names: [{ name: "Kalle", source: { kind: "other", where: "HubSpot contact 4711" } }],
    });
    shown(w, given);
  });

  test(`${tool}: a name only in the reader's own mail is refused, so is one in quoted history`, async () => {
    const w = started();
    const own = await call(w, "Hello Maryam Berg", { names: [named("Maryam Berg", "t8")] });
    expect(own).toContain('"Maryam Berg" is not in mail t8');
    const quoted = await call(w, "Hello Maryam Berg", { names: [named("Maryam Berg", "t7")] });
    expect(quoted).toContain('"Maryam Berg" is not in mail t7');
    const html = await call(w, "Hello Maryam Berg", { names: [named("Maryam Berg", "t6")] });
    expect(html).toContain('"Maryam Berg" is not in mail t6');
    const draft = await call(w, "Dear Zebediah Quux", { names: [named("Zebediah Quux", "t3")] });
    expect(draft).toContain('"Zebediah Quux" is not in mail t3');
    untouched(w);
  });

  test(`${tool}: what the sender wrote themselves, and their From and Cc names, are sources`, async () => {
    const w = started({ choose: "draft" });
    // Kerstin Ek is only in the HTML-only mail's own text, Maria Lind only on a Cc.
    const answer = await call(w, "Hej Kerstin Ek och Maria Lind", {
      names: [named("Kerstin Ek", "t6"), named("Maria Lind", "t9")],
    });
    expect(answer).toStartWith("The reader saved it as a draft: ");
  });

  test(`${tool}: a message id is a source, and "Surname, First" matches`, async () => {
    const w = started({ choose: "draft" });
    const answer = await call(w, "Hej Pär Öberg och Kerstin Ek", {
      names: [named("Pär Öberg", "m51"), named("Kerstin Ek", "t4")],
    });
    expect(answer).toStartWith("The reader saved it as a draft: ");
    const before = w.writes().length;
    const wrong = await call(w, "Hej Eva Nord", { names: [named("Eva Nord", "m51")] });
    expect(wrong).toContain('"Eva Nord" is not in mail m51');
    expect(w.writes().length).toBe(before);
  });

  test(`${tool}: an unreadable source is refused, never taken as verified`, async () => {
    const w = started();
    const answer = await call(w, "Hej Göran,", { names: [named("Göran Persson", "nope")] });
    expect(answer).toContain("mail source nope");
    expect(answer).toContain("could not be read");
    untouched(w);
  });

  test(`${tool}: a capitalised word after a greeting or at the start of a sentence needs a source`, async () => {
    const w = started();
    const greeting = await call(w, "Hej Anna,\nTack för mailet.", { names: [] });
    expect(greeting).toContain('"Anna"');
    const sentence = await call(w, "Hej,\nMaryam sa att det går bra.", { names: [] });
    expect(sentence).toContain('"Maryam"');
    const both = await call(w, "Hej Anna,\n\nMaryam sa att det går bra. Sedan kom Kalle.", {
      names: [],
    });
    expect(both).toContain('"Anna"');
    expect(both).toContain('"Maryam"');
    expect(both).toContain('"Kalle"');
    expect(both).toContain("`names`");
    expect(both).toContain("`not_names`");
    untouched(w);
    // The same words with sources are shown.
    const fine = await call(w, "Hej Anna,\n\nMaryam sa att det går bra.", {
      names: [asked("Anna"), asked("Maryam")],
    });
    shown(w, fine);
  });

  test(`${tool}: a genitive ending is covered by the name`, async () => {
    const w = started();
    const answer = await call(w, "Annas bil, Anna's hus och Lars' båt.", {
      names: [asked("Anna"), asked("Lars")],
    });
    shown(w, answer);
  });

  test(`${tool}: not_names covers a word that is no person, and a name cannot hide as one for free`, async () => {
    const w = started();
    const refused = await call(w, "We meet at Acme in Stockholm.", { names: [] });
    expect(refused).toContain('"Acme"');
    expect(refused).toContain('"Stockholm"');
    untouched(w);
    const fine = await call(w, "We meet at Acme in Stockholm.", {
      names: [],
      not_names: ["Acme", "Stockholm"],
    });
    shown(w, fine);
  });

  test(`${tool}: skipped words need nothing: weekdays, acronyms, addresses, links, digits, image markers`, async () => {
    const w = started();
    const answer = await call(
      w,
      "Hello,\nSee you on Tuesday 5 October. The PDF is at https://Example.com/Anna and mail Anna@example.com, ticket AB12, [image: Anna]. Tack, bästa hälsningar",
      { names: [] },
    );
    shown(w, answer);
  });

  test(`${tool}: a listed name that is in no text is harmless`, async () => {
    const w = started();
    const answer = await call(w, "Hello", { names: [named("Zed Zorro", "nope"), asked("Qux")] });
    shown(w, answer);
  });

  // A forward has no html: its note is plain text.
  if (tool !== "gmail_forward")
    test(`${tool}: the visible text of the html is scanned`, async () => {
      const w = started();
      const answer = await call(w, "Hello", {
        html: '<p>Hello <b>Kalle</b></p><a href="https://example.com/Zorro">link</a>',
        names: [],
      });
      expect(answer).toContain('"Kalle"');
      expect(answer).not.toContain("Zorro");
      untouched(w);
    });

  test(`${tool}: the reader's own edits on the card are not checked`, async () => {
    const w = started({
      edit: async (spec) => ({
        choice: "send",
        subject: spec.mail.subject,
        text: "Hej Gorån, Qvux",
      }),
    });
    const answer = await call(w, "Hello", { names: [] });
    expect(answer).toStartWith("The reader sent it: ");
    const sent = w.gmail.sent[0]?.raw ?? "";
    expect(bodyOf(sent)).toContain("Gorån");
  });

  if (NEW.includes(tool)) {
    test(`${tool}: names in the subject and in the recipients' display names are checked`, async () => {
      const w = started();
      const answer = await w.callAsIs(tool, {
        to: "Kalle Anka <kalle@example.com>, b@example.com",
        cc: '"Svensson, Eva" <eva@example.com>',
        subject: "Offer for Acme",
        body: "Hello",
        names: [],
      });
      for (const word of ["Kalle", "Anka", "Svensson", "Eva", "Offer", "Acme"]) {
        expect(answer).toContain(`"${word}"`);
      }
      untouched(w);
      const fine = await w.callAsIs(tool, {
        to: "Kalle Anka <kalle@example.com>",
        subject: "Offer for Acme",
        body: "Hello",
        names: [asked("Kalle Anka")],
        not_names: ["Offer", "Acme"],
      });
      shown(w, fine);
    });

    test(`${tool}: a new mail has no thread to read names from`, async () => {
      const w = started();
      const answer = await call(w, "Hej Ada Lovelace", { names: [] });
      expect(answer).toContain('"Ada"');
      expect(answer).toContain('"Lovelace"');
      untouched(w);
    });
  } else {
    test(`${tool}: the From names of the thread being answered are evidence without an entry`, async () => {
      const w = started({ choose: "draft" });
      const answer = await call(w, "Hej Ada Lovelace och Bob", { names: [] });
      expect(answer).toStartWith("The reader saved it as a draft: ");
      const before = w.writes().length;
      const other = await call(w, "Hej Dana", { names: [] });
      expect(other).toContain('"Dana"');
      expect(w.writes().length).toBe(before);
    });
  }
}

test("gmail_forward scans the session's note, never the forwarded text", async () => {
  const w = started({ choose: "send" });
  // t6's last message holds Kerstin Ek and Maryam Berg, and t1's holds Jimmy and Café.
  for (const thread of ["t6", "t1"]) {
    const answer = await w.callAsIs("gmail_forward", {
      thread_id: thread,
      to: "x@example.com",
      note: "FYI",
      names: [],
    });
    expect(answer).toStartWith("The reader sent it: ");
  }
  const sent = bodyOf(w.gmail.sent[1]?.raw);
  expect(sent).toContain("Forwarded message");
  expect(sent).toContain("Works for me");
  const refused = await w.callAsIs("gmail_forward", {
    thread_id: "t6",
    to: "Kalle Anka <k@example.com>",
    note: "FYI, ask Kalle",
    names: [],
  });
  expect(refused).toContain('"Kalle"');
  expect(refused).toContain('"Anka"');
  expect(w.gmail.sent.length).toBe(2);
});

test("a reply's inherited recipients and subject are not scanned", async () => {
  const w = started({ choose: "send" });
  // t1's subject "Plans för Tuesday" and its recipients Jimmy, Bob, carol need no entry.
  const answer = await w.callAsIs("gmail_reply", { thread_id: "t1", body: "Yes.", names: [] });
  expect(answer).toStartWith("The reader sent it: ");
});

test("every problem comes in one answer: sources, unreadable ones and uncovered words", async () => {
  const w = started();
  const answer = await w.callAsIs("gmail_send", {
    to: "x@example.com",
    subject: "Hej",
    body: "Hej Goran, Anna and Mariam ask about Acme.",
    names: [named("Goran Persson", "t9"), named("Anna Sol", "nope")],
  });
  expect(answer).toContain('"Goran Persson" is not in mail t9');
  expect(answer).toContain("could not be read");
  expect(answer).toContain('"Mariam"');
  expect(answer).toContain('"Acme"');
  untouched(w);
});

test("a name written with other diacritics than the source is refused", async () => {
  const w = started();
  const answer = await w.callAsIs("gmail_send", {
    to: "x@example.com",
    subject: "Hej",
    body: "Hej Pär Oberg",
    names: [named("Pär Oberg", "m51")],
  });
  expect(answer).toContain('"Pär Oberg" is not in mail m51');
  expect(answer).toContain('"Öberg"');
  untouched(w);
});

test("a recombined full name is refused in a reply, though each word is known from the thread", async () => {
  const w = started({ choose: "draft" });
  const reply = (body: string) => w.callAsIs("gmail_reply", { thread_id: "t10", body, names: [] });
  const refused = await reply("Hej Anna Karlsson, tack.");
  expect(refused).toStartWith("Not done: ");
  expect(refused).toContain('"Anna Karlsson"');
  expect(refused).toContain("not together as one name");
  untouched(w);
  const both = await reply("Hej Anna Karlsson, Per Berg och Maryam.");
  expect(both).toContain('"Anna Karlsson", "Per Berg"');
  expect(both).toContain('"Maryam"');
  for (const fine of [
    "Hej Anna Berg",
    "Hej Per Karlsson och Anna Berg",
    "Hej Anna, hej Karlsson",
    "Anna Bergs bil",
    "Hej Anna.\nKarlsson sa nej.",
  ]) {
    expect(await reply(fine)).toStartWith("The reader saved it as a draft: ");
  }
});

test("a recombined full name is refused in a new mail with two names entries", async () => {
  const w = started();
  const names = [asked("Anna Berg"), asked("Per Karlsson")];
  const refused = await w.callAsIs("gmail_send", {
    to: "x@example.com",
    subject: "Hej",
    body: "Hej Anna Karlsson",
    names,
  });
  expect(refused).toContain('"Anna Karlsson"');
  const inRecipient = await w.callAsIs("gmail_new_draft", {
    to: "Per Berg <x@example.com>",
    subject: "Hej",
    body: "Hej",
    names,
  });
  expect(inRecipient).toContain('"Per Berg"');
  untouched(w);
  const fine = await w.callAsIs("gmail_send", {
    to: "x@example.com",
    subject: "Hej",
    body: "Hej Anna Berg och Per",
    names,
  });
  shown(w, fine);
});

test("Surname, First evidence, a not_names word and a greeting do not break a full name", async () => {
  const w = started({ choose: "draft" });
  const draft = "The reader saved it as a draft: ";
  // t4's sender is written "Ek, Kerstin".
  const reply = (body: string, extra = {}) =>
    w.callAsIs("gmail_reply", { thread_id: "t4", body, names: [], ...extra });
  expect(await reply("Hej Kerstin Ek")).toStartWith(draft);
  expect(await reply("Acme Kerstin Ek", { not_names: ["Acme"] })).toStartWith(draft);
  expect(await reply("Hello Kerstin Ek")).toStartWith(draft);
  expect(await reply("Kerstin and Ek")).toStartWith(draft);
});

test("an address, a link or a bare domain is no written name, in a mail source or as a sender", async () => {
  const w = started({ choose: "draft" });
  const send = (names: unknown[], body: string) =>
    w.callAsIs("gmail_send", { to: "x@example.com", subject: "Hej", body, names });
  for (const id of ["t11", "t12"]) {
    const answer = await send([named("Goran", id)], "Hej Goran");
    expect(answer).toStartWith("Not done: ");
    expect(answer).toContain('"Goran" is not in mail');
  }
  untouched(w);
  // The display name is evidence, and so is ordinary text in the same body.
  const fine = await send(
    [named("Göran", "t11"), named("Ulrika Holm", "t11")],
    "Hej Göran och Ulrika Holm",
  );
  expect(fine).toStartWith("The reader saved it as a draft: ");
  // A sender that is only an address gives nothing automatically in a reply.
  const reply = await w.callAsIs("gmail_reply", { thread_id: "t12", body: "Hej Goran", names: [] });
  expect(reply).toContain('"Goran"');
  expect(w.gmail.drafts.size).toBe(1);
});

test("links with a query, port or fragment, and non-ASCII addresses, are no written name", async () => {
  const w = started({ choose: "draft" });
  const send = (name: string) =>
    w.callAsIs("gmail_send", {
      to: "x@example.com",
      subject: "Hej",
      body: `Hej ${name}`,
      names: [named(name, "t13")],
    });
  for (const name of ["Goran", "Andre", "André", "Berg", "Anna Karlsson"]) {
    const answer = await send(name);
    expect(answer).toStartWith("Not done: ");
    expect(answer).toContain(`"${name}" is not`);
  }
  untouched(w);
  // Words of ordinary text next to an address stay evidence, even when a comma touches it.
  expect(await send("Åke Lind")).toStartWith("The reader saved it as a draft: ");
  expect(await send("Åke")).toStartWith("The reader saved it as a draft: ");
  expect(await send("Dana")).toStartWith("The reader saved it as a draft: ");
});
