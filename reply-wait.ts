/**
 * Snooze > "Until reply": a session sleeps until somebody else writes in its
 * linked mail, and is woken with a message saying who. The menu entry is
 * offered per session (`drawOptions`), the click stores the wait and snoozes
 * (`start`), and every refresh of the mail looks at the waits (`check`), so
 * there is no second poller of Gmail. The waits are in `api.state`, so a
 * restart of the host goes on with them.
 */

import type { ExtensionApi, ExtensionSession, SnoozeOption } from "@prifly/extension-api";
import { pickConnection } from "./connection";
import { failureText } from "./gmail";
import { type MailFace, mailFace } from "./mail-face";
import {
  canRemember,
  mailKey,
  readState,
  sessionOf,
  type Wait,
  type WaitThread,
} from "./mail-state";
import type { MailWorld } from "./mail-world";
import {
  arrivedText,
  endMessage,
  type Hit,
  lastText,
  repliesIn,
  replyMessage,
  signedOutLabel,
  WEEK_MS,
  waitLabel,
} from "./reply";

/** The manifest's id of the Snooze entry. */
export const ENTRY = "reply";

/** A snooze end this close to the wait's own is the same one: the host rounds. */
const SAME_END_MS = 1000;

/** The longest a timer may wait. */
const TIMER_MAX = 2 ** 31 - 1;

/** What a session carries that this prifly may or may not say. */
type Facts = ExtensionSession & { snoozedUntil?: string; archived?: boolean };

/** Whether this prifly keeps state and tells whether a session is snoozed: without both, no option. */
export const canWait = (api: ExtensionApi): boolean =>
  canRemember(api) && (api.features?.includes("session-facts") ?? false);

const same = (one: Wait, other: Wait): boolean =>
  one.session === other.session && one.until === other.until;

/** The messages the menu's reading knew, by mail key. */
type Seen = Map<string, Set<string>>;

type Offer = { option: SnoozeOption; seen?: Seen };

export class ReplyWaits {
  private readonly world: MailWorld;
  /** What the menu was drawn from, by session: the baseline of a click. */
  private menu = new Map<string, Seen>();
  /** Waits whose message was delivered: never prompted again in this run. */
  private readonly sent = new Set<string>();
  /** Sessions whose wait is stored but whose snooze is not yet set: a look leaves them be. */
  private readonly starting = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(world: MailWorld) {
    this.world = world;
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private get api(): ExtensionApi {
    return this.world.api;
  }

  private signedIn(account: string): boolean {
    const connection = pickConnection(this.api, account);
    return connection !== null && connection.state !== "needs-sign-in";
  }

  /** Why the mail of `account` cannot be waited on yet; null when it can. */
  private trouble(account: string): string | null {
    if (!this.signedIn(account)) return "Gmail not signed in";
    if (this.world.readAt === 0) return "mail not read yet";
    const read = this.world.readOf(account);
    if (read === "sign-in") return "Gmail not signed in";
    return read === "failed" ? "mail could not be read" : null;
  }

  private offer(session: string): Offer {
    const links = this.world.state.links[session] ?? [];
    const off = (detail: string): Offer => ({ option: { id: ENTRY, enabled: false, detail } });
    if (links.length === 0) return off("no mail linked");
    const faces: MailFace[] = [];
    const seen: Seen = new Map();
    for (const link of links) {
      const trouble = this.trouble(link.account);
      if (trouble !== null) return off(trouble);
      const face = this.world.face(mailKey(link.account, link.thread));
      if (face === undefined) return off("mail not found in Gmail");
      faces.push(face);
      seen.set(
        mailKey(link.account.toLowerCase(), link.thread),
        new Set(face.notes.map((n) => n.id)),
      );
    }
    const [face] = faces;
    const [link] = links;
    const detail =
      faces.length === 1 && face !== undefined && link !== undefined
        ? lastText(face, link.account)
        : `${faces.length} mails`;
    return { option: { id: ENTRY, enabled: true, detail }, seen };
  }

  /** The entry on every session of the Snooze menu, from the mail as last read. */
  drawOptions(): void {
    if (!canWait(this.api)) return;
    const options: Record<string, SnoozeOption[]> = {};
    const menu = new Map<string, Seen>();
    for (const { id } of this.api.sessions()) {
      const { option, seen } = this.offer(id);
      options[id] = [option];
      if (seen !== undefined) menu.set(id, seen);
    }
    this.menu = menu;
    this.api.snoozeOptions(options);
  }

  /** The thread read fresh, as the baseline of a wait; a reply the menu did not know refuses it. */
  private async baseline(session: string, account: string, thread: string): Promise<WaitThread> {
    const client = this.world.client(account);
    if (client === null) throw new Error(`Not snoozed: Gmail is not signed in for ${account}.`);
    const got = await mailFace(client, thread);
    if (!got.ok) {
      const gone = got.kind === "http" && got.status === 404;
      throw new Error(
        got.kind === "sign-in"
          ? `Not snoozed: Gmail is not signed in for ${account}.`
          : gone
            ? "Not snoozed: a linked mail is gone from Gmail."
            : `Not snoozed: Gmail could not be read. ${failureText(got)}`,
      );
    }
    const knew = this.menu.get(session)?.get(mailKey(account.toLowerCase(), thread));
    const reply = knew === undefined ? undefined : repliesIn(got.value.notes, knew, account)[0];
    if (reply !== undefined) throw new Error(`Not snoozed: ${arrivedText(reply)}.`);
    const known = got.value.notes.map((note) => note.id);
    return { account, thread, subject: got.value.subject, known };
  }

  /** The reader chose "Until reply" on `session`: the wait is stored, then the session snoozed. */
  async start(session: string): Promise<void> {
    if (!canWait(this.api)) {
      throw new Error("Not snoozed: this prifly cannot keep a wait for a reply. Update it.");
    }
    const links = (await readState(this.api)).links[session] ?? [];
    if (links.length === 0) throw new Error("Not snoozed: no mail is linked to this session.");
    const threads: WaitThread[] = [];
    for (const link of links) threads.push(await this.baseline(session, link.account, link.thread));
    const until = Date.now() + WEEK_MS;
    const label = waitLabel(threads);
    const wait: Wait = { session, until, label, signedOut: false, threads };
    this.starting.add(session);
    try {
      await this.world.change((state) => {
        state.waits = [...state.waits.filter((each) => each.session !== session), wait];
      });
      try {
        this.api.snooze(session, { until, label });
      } catch (caught) {
        await this.drop(wait);
        throw caught;
      }
    } finally {
      this.starting.delete(session);
    }
    this.schedule();
  }

  /** Looks at every wait, with the mail as the refresh just read it. */
  async check(): Promise<void> {
    for (const wait of [...this.world.state.waits]) {
      try {
        await this.look(wait);
      } catch (caught) {
        this.api.log("wait_failed", {
          message: caught instanceof Error ? caught.message : String(caught),
        });
      }
    }
    this.schedule();
  }

  /** The snooze is not the one the wait set: the reader woke the session, or snoozed it anew. */
  private byHand(wait: Wait, session: Facts): boolean {
    if (!(this.api.features?.includes("session-facts") ?? false)) return false;
    if (session.snoozedUntil === undefined) {
      // Absent means "woken" only for a session in the sidebar's list. One prifly knows only from
      // its history (quiet for 12 hours) never tells its snooze: not known, so the wait goes on.
      const listed = this.api.sessions().some((each) => each.id === wait.session);
      return listed && Date.now() < wait.until;
    }
    return !(Math.abs(Date.parse(session.snoozedUntil) - wait.until) <= SAME_END_MS);
  }

  private async look(wait: Wait): Promise<void> {
    if (this.starting.has(wait.session)) return;
    const key = `${wait.session}@${wait.until}`;
    // Told already: only the removal is left, and never a second message.
    if (this.sent.has(key)) return await this.drop(wait);
    const session: Facts | null = sessionOf(this.api, wait.session);
    if (session === null || session.archived === true || this.byHand(wait, session)) {
      return await this.drop(wait);
    }
    const { hits, unreadable } = this.reading(wait);
    const [first] = hits;
    if (first !== undefined) return await this.wake(wait, replyMessage(first));
    if (Date.now() >= wait.until) return await this.wake(wait, endMessage(wait, unreadable));
    await this.relabel(wait, unreadable === "sign-in");
  }

  /** The replies in the waiting threads, the first one first, and why a thread could not be read. */
  private reading(wait: Wait): { hits: Hit[]; unreadable: "sign-in" | "failed" | null } {
    const hits: Hit[] = [];
    let unreadable: "sign-in" | "failed" | null = null;
    for (const thread of wait.threads) {
      const read = this.world.readOf(thread.account);
      if (read !== "ok") {
        unreadable = unreadable === "sign-in" || read === "sign-in" ? "sign-in" : "failed";
        continue;
      }
      const face = this.world.face(mailKey(thread.account, thread.thread));
      const known = new Set(thread.known);
      for (const note of face === undefined ? [] : repliesIn(face.notes, known, thread.account)) {
        hits.push({ note, thread });
      }
    }
    return { hits: hits.sort((one, other) => one.note.at - other.note.at), unreadable };
  }

  /** Prompt first, remove after: a crash in between never leaves a session asleep with nothing to wake it. */
  private async wake(wait: Wait, text: string): Promise<void> {
    let delivered = false;
    try {
      delivered = (await this.api.prompt(wait.session, text)).delivered;
    } catch (caught) {
      this.api.log("wake_failed", {
        message: caught instanceof Error ? caught.message : String(caught),
      });
    }
    if (!delivered) return;
    this.sent.add(`${wait.session}@${wait.until}`);
    this.api.log("woke", { session: wait.session });
    await this.drop(wait);
  }

  private async drop(wait: Wait): Promise<void> {
    try {
      await this.world.change((state) => {
        state.waits = state.waits.filter((each) => !same(each, wait));
      });
      this.sent.delete(`${wait.session}@${wait.until}`);
    } catch (caught) {
      this.api.log("wait_drop_failed", {
        message: caught instanceof Error ? caught.message : String(caught),
      });
    }
  }

  /** While Gmail needs a sign-in the Snoozed list says so; the label comes back when it can be read. */
  private async relabel(wait: Wait, signedOut: boolean): Promise<void> {
    if (signedOut === wait.signedOut) return;
    try {
      const label = signedOut ? signedOutLabel(wait) : wait.label;
      this.api.snooze(wait.session, { until: wait.until, label });
    } catch (caught) {
      this.api.log("relabel_failed", {
        message: caught instanceof Error ? caught.message : String(caught),
      });
      return;
    }
    await this.world.change((state) => {
      const kept = state.waits.find((each) => same(each, wait));
      if (kept !== undefined) kept.signedOut = signedOut;
    });
  }

  /** A look at the very end of the soonest wait, not up to a refresh late. */
  schedule(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (this.stopped) return;
    const now = Date.now();
    const ends = this.world.state.waits.map((wait) => wait.until).filter((until) => until > now);
    if (ends.length === 0) return;
    const delay = Math.min(Math.min(...ends) - now + 250, TIMER_MAX);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.world.refresh();
    }, delay);
  }
}
