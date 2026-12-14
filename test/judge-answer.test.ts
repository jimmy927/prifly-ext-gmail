/** What the judge keeps and checks: the kept answers, the model's answer, and what the log holds. */

import { afterEach, expect, test } from "bun:test";
import { parseAnswer, parseJudgements } from "../judge";
import { SELF } from "./fake-gmail";
import { bySubject, ok } from "./fake-llm";
import { both, consider, ONE, start, stopJudges } from "./judge-world";
import { DAY, reply } from "./status-world";

afterEach(stopJudges);

test("no log line holds mail text, a session's words or the model's answer", async () => {
  const parts = await start({
    sessions: [
      {
        ...ONE,
        title: "Zebra budget session",
        brief: {
          done: ["Zebra done line"],
          next: [],
          blocked: [],
          blockedOnYou: ["Zebra ask line"],
        },
      },
    ],
    links: {
      [ONE.id]: [{ account: SELF, thread: "t1", subject: "Plans för Tuesday", from: "Bob" }],
    },
    reply: bySubject({ "Plans för Tuesday": ["reader", "Zebra answer line"] }),
    mailbox: (gmail) => {
      both(gmail);
      reply(gmail, "t1", {
        from: "Eva <eva@example.com>",
        text: "Zebra secret text",
        labels: ["INBOX"],
      });
    },
  });
  await consider(parts);
  expect(parts.llm.requests.length).toBe(1);
  parts.llm.reply = () => ok("Zebra not json");
  parts.clock.advance(DAY);
  await consider(parts);
  const text = JSON.stringify(parts.fake.logs);
  expect(parts.fake.logs.length).toBeGreaterThan(0);
  for (const secret of ["Zebra", "Plans", "Invoice", "Café", "Dana", "Bob", "Ada"]) {
    expect(text).not.toContain(secret);
  }
});

test("parseAnswer takes a valid row, ignores an unknown mail and a unknown move, and keeps the first", () => {
  const asked = new Set(["a", "b"]);
  const text = JSON.stringify({
    mails: [
      { mail: "a", move: "other", line: "  Waiting for Anna \n" },
      { mail: "a", move: "reader", line: "second" },
      { mail: "zzz", move: "reader", line: "unknown mail" },
      { mail: "b", move: "sideways", line: "unknown move" },
    ],
  });
  expect([...(parseAnswer(text, asked) ?? [])]).toEqual([
    ["a", { move: "other", line: "Waiting for Anna" }],
  ]);
  expect(
    parseAnswer(JSON.stringify({ mails: [{ mail: "a", move: "reader", line: "" }] }), asked)?.get(
      "a",
    ),
  ).toEqual({ move: "none", line: "" });
  expect(parseAnswer("[]", asked)).toBeNull();
  expect(parseAnswer("nope", asked)).toBeNull();
});

test("parseJudgements keeps what is an answer and nothing else", () => {
  const kept = parseJudgements({
    answers: {
      a: { key: "k", move: "done", line: "Paid" },
      b: { key: "k", move: "weird", line: "x" },
      c: "text",
      d: { key: 1, move: "none", line: "" },
    },
  });
  expect([...kept.keys()]).toEqual(["a"]);
  expect(parseJudgements(null).size).toBe(0);
  expect(parseJudgements({ answers: 3 }).size).toBe(0);
});

test("parseJudgements keeps the thread noted with an answer, and reads one without", () => {
  const kept = parseJudgements({
    answers: {
      a: { key: "k", move: "done", line: "Paid", seen: "abc" },
      b: { key: "k", move: "done", line: "Paid" },
      c: { key: "k", move: "done", line: "Paid", seen: 7 },
    },
  });
  expect(kept.get("a")?.seen).toBe("abc");
  expect(kept.get("b")).toEqual({ key: "k", move: "done", line: "Paid" });
  expect(kept.get("c")).toEqual({ key: "k", move: "done", line: "Paid" });
});
