import { afterEach, expect, test } from "bun:test";
import * as extension from "../index";
import { activate } from "../index";
import { WEEK_MS } from "../reply";
import type { FactSession } from "./fake-api";
import {
  ANNA,
  done,
  held,
  ID,
  look,
  realNow,
  sleeping,
  started,
  until,
  waits,
  written,
} from "./reply-world";

afterEach(done);

test("a delivery failure counts, and says the mail could not be delivered", async () => {
  const w = await sleeping();
  written(w, "t1", { from: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>" });
  await look();
  expect(w.fake.prompts[0]?.text).toContain("may not have been delivered");
});

test("a session the sidebar's list leaves out, but prifly finds, is woken", async () => {
  const w = await sleeping({ unlisted: true });
  written(w, "t1", { from: ANNA });
  await look();
  expect(w.fake.prompts).toHaveLength(1);
});

test("after 7 days with no reply the session is told nobody replied", async () => {
  const w = await sleeping();
  const at = Date.now();
  Date.now = () => at + WEEK_MS + 5000;
  await look();
  expect(w.fake.prompts).toHaveLength(1);
  expect(w.fake.prompts[0]?.text).toContain("Nobody replied within 7 days");
  expect(waits(w)).toEqual([]);
});

test("at the 7 days a reply that is there still wins, and an unreadable Gmail is said so", async () => {
  const w = await sleeping();
  const at = Date.now();
  Date.now = () => at + WEEK_MS + 5000;
  w.gmail.throttle.status = 500;
  w.gmail.throttle.times = 100;
  await look();
  const text = w.fake.prompts[0]?.text ?? "";
  expect(text).toContain("did not answer");
  expect(text).not.toContain("Nobody replied");
  w.stop();
  const late = await sleeping();
  const now = Date.now();
  written(late, "t1", { from: ANNA });
  Date.now = () => now + WEEK_MS + 5000;
  await look();
  expect(late.fake.prompts[0]?.text).toContain("Anna Berg replied");
});

test("at the 7 days a lost sign-in is said, and a host that was down is caught up", async () => {
  const w = await sleeping();
  const at = Date.now();
  Date.now = () => at + WEEK_MS + 5000;
  w.connections.endpoint.revoke("g-1");
  w.stop();
  held.stop = activate(w.fake.api);
  await until(() => w.fake.prompts.length === 1);
  expect(w.fake.prompts[0]?.text).toContain("needed a sign-in");
});

test("the end comes by itself, not at the next refresh", async () => {
  const at = Date.now();
  const w = await started();
  Date.now = () => at - WEEK_MS + 1500;
  await extension.snooze("reply", ID);
  Date.now = realNow;
  // The look re-arms the timer by the real clock; nothing but the timer then wakes it.
  await look();
  expect(w.fake.prompts).toEqual([]);
  await until(() => w.fake.prompts.length === 1);
  expect(w.fake.prompts[0]?.text).toContain("Nobody replied");
});

test("a read receipt is not a reply, and a delivery-status notice does not claim failure", async () => {
  const w = await sleeping();
  written(w, "t1", {
    from: ANNA,
    headers: { "Content-Type": "multipart/report; report-type=disposition-notification" },
  });
  await look();
  expect(w.fake.prompts).toEqual([]);
  written(w, "t1", {
    from: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>",
    headers: { "Content-Type": "multipart/report; report-type=delivery-status" },
  });
  await look();
  const text = w.fake.prompts[0]?.text ?? "";
  expect(text).toContain("may not have been delivered");
  expect(text).not.toContain("could not be delivered");
});

test("the end message keeps Gmail's capital", async () => {
  const w = await sleeping();
  const at = Date.now();
  Date.now = () => at + WEEK_MS + 5000;
  w.connections.endpoint.revoke("g-1");
  await look();
  expect(w.fake.prompts[0]?.text).toContain("but Gmail needed a sign-in at the end");
  w.stop();
  Date.now = realNow;
  const slow = await sleeping();
  const later = Date.now();
  slow.gmail.throttle.status = 500;
  slow.gmail.throttle.times = 100;
  Date.now = () => later + WEEK_MS + 5000;
  await look();
  expect(slow.fake.prompts[0]?.text).toContain("but Gmail did not answer at the end");
});

test("a session only the lookup knows keeps its wait, though it shows no snooze", async () => {
  const w = await sleeping({ unlisted: true });
  expect((w.fake.api.session(ID) as FactSession | null)?.snoozedUntil).toBeUndefined();
  await look();
  await look();
  expect(waits(w)).toHaveLength(1);
  // A relabel there changes the label only, never the end.
  w.connections.endpoint.revoke("g-1");
  await look();
  expect(w.fake.snoozes.at(-1)?.snooze?.until).toBe(waits(w)[0]?.until ?? 0);
  w.connections.endpoint.revive("g-1");
  w.stop();
  held.stop = activate(w.fake.api);
  await look();
  expect(waits(w)).toHaveLength(1);
  expect(w.fake.prompts).toEqual([]);
  written(w, "t1", { from: ANNA });
  await look();
  expect(w.fake.prompts[0]?.text).toContain("Anna Berg replied");
});

test("such a session gets the 7-day message, and loses its wait when archived", async () => {
  const w = await sleeping({ unlisted: true });
  const at = Date.now();
  Date.now = () => at + WEEK_MS + 5000;
  await look();
  expect(w.fake.prompts[0]?.text).toContain("Nobody replied within 7 days");
  Date.now = realNow;
  w.stop();
  const gone = await sleeping({ unlisted: true, session: { archived: true } });
  await look();
  expect(gone.fake.prompts).toEqual([]);
  expect(waits(gone)).toEqual([]);
});
