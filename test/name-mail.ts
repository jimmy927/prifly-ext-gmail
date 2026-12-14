/** Invented mail for the name check's tests: a fake mailbox holding messages with known names. */

import { b64, type FakeGmail, SELF } from "./fake-gmail";

type Json = Record<string, unknown>;

export type Written = {
  id: string;
  thread: string;
  from: string;
  to?: string;
  cc?: string;
  body: string;
  /** "text/html" makes the body an HTML-only mail. */
  type?: "text/plain" | "text/html";
  labels?: string[];
  subject?: string;
};

/** One message as the fake Gmail stores it. */
export function written(mail: Written): Json {
  const headers: Record<string, string> = {
    From: mail.from,
    Date: "Mon, 5 Oct 2026 09:00:00 +0200",
    Subject: mail.subject ?? "Topic",
    "Message-ID": `<${mail.id}@example.com>`,
  };
  if (mail.to !== undefined) headers["To"] = mail.to;
  if (mail.cc !== undefined) headers["Cc"] = mail.cc;
  return {
    id: mail.id,
    threadId: mail.thread,
    labelIds: mail.labels ?? ["INBOX"],
    historyId: "20",
    payload: {
      mimeType: mail.type ?? "text/plain",
      headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
      body: { size: mail.body.length, data: b64(mail.body) },
    },
  };
}

/** The mailbox of the name-check tests, on top of the fake's own threads t1 and t2. */
export function withNames(gmail: FakeGmail): void {
  const put = (thread: string, ...mails: Omit<Written, "thread">[]) =>
    gmail.threads.set(
      thread,
      mails.map((each) => written({ ...each, thread })),
    );
  // Göran Persson wrote this himself, and Maria Lind is on its Cc.
  put("t9", {
    id: "m9",
    from: "Göran Persson <goran@example.com>",
    to: `Jimmy <${SELF}>`,
    cc: "Maria Lind <maria@example.com>",
    body: "Hi,\nThe offer from Acme is fine.\nRegards\nGöran Persson, Sales",
  });
  // A mail the reader wrote: its text and recipients prove nothing.
  put("t8", {
    id: "m8",
    from: `Jimmy <${SELF}>`,
    to: "Maryam Berg <maryam@example.com>",
    labels: ["SENT"],
    body: "Hello Maryam Berg, here is the plan.",
  });
  // Someone else's mail that only quotes the reader's dictated one.
  put("t7", {
    id: "m7",
    from: "Dana <dana@example.com>",
    to: `Jimmy <${SELF}>`,
    body: "Thanks, that works.\n\nOn Mon, 5 Oct 2026 at 09:00, Jimmy <jimmy@example.com> wrote:\n> Hello Maryam Berg, here is the plan.\n> Regards Jimmy",
  });
  // An HTML-only mail whose quoted history is in a blockquote.
  put("t6", {
    id: "m6",
    from: "Dana <dana@example.com>",
    to: `Jimmy <${SELF}>`,
    type: "text/html",
    body: "<div>Thanks, Kerstin Ek is the contact.</div><blockquote>Hello Maryam Berg</blockquote>",
  });
  // A thread of two messages, to read one of them by its message id.
  put(
    "t5",
    { id: "m50", from: "Eva Nord <eva@example.com>", to: `Jimmy <${SELF}>`, body: "First." },
    { id: "m51", from: "Pär Öberg <par@example.com>", to: `Jimmy <${SELF}>`, body: "Second." },
  );
  // A mail in "Surname, First" form, a draft of the reader's, and a forwarded-text carrier.
  put("t4", {
    id: "m40",
    from: '"Ek, Kerstin" <kerstin@example.com>',
    to: `Jimmy <${SELF}>`,
    body: "Hej,\nDet blir bra.",
  });
  put("t3", {
    id: "m30",
    from: `Jimmy <${SELF}>`,
    to: "Zebediah Quux <z@example.com>",
    labels: ["DRAFT"],
    body: "Dear Zebediah Quux,",
  });
  // Two people whose first names and surnames can be wrongly recombined.
  put(
    "t10",
    { id: "m100", from: "Anna Berg <anna@example.com>", to: `Jimmy <${SELF}>`, body: "One." },
    { id: "m101", from: "Per Karlsson <per@example.com>", to: `Jimmy <${SELF}>`, body: "Two." },
  );
  // Göran Persson's name only as an address or link in the body, or as the display name of a sender.
  put("t11", {
    id: "m110",
    from: "Göran Persson <goran@example.com>",
    to: `Jimmy <${SELF}>`,
    body: "Write to goran.persson@example.com or see https://linkedin.com/in/goran and example.com/goran.\nRegards, Ulrika Holm",
  });
  put("t12", {
    id: "m120",
    from: "goran.persson@example.com <goran.persson@example.com>",
    to: `Jimmy <${SELF}>`,
    body: "Hi.",
  });
  // Names only inside links without a path slash, and in an address with a non-ASCII local part.
  put("t13", {
    id: "m130",
    from: "Dana <dana@example.com>",
    to: `Jimmy <${SELF}>`,
    body: "https://example.com?contact=goran https://example.com:8080/goran https://example.com#goran https://goran_p.example.com/\nandré.berg@example.com\nAnna anna@example.com Karlsson\nÅke Lind,ake.lind@example.com",
  });
}
