/**
 * The mail the extension has in hand: the unread and starred threads of the
 * account in use, the threads sessions are linked to, and what is drawn from
 * them (the button's glow and each session's chips). Read every
 * `refreshSeconds`; while the mailbox's `historyId` has not moved, a refresh
 * is one small request, and otherwise only threads that changed are read.
 */

import type { ExtensionApi, ExtensionConnection } from "@prifly/extension-api";
import { loadChosen, pickConnection } from "./connection";
import { failureText, type GmailClient, type GmailResult, gmailClient } from "./gmail";
import { isRecord, str } from "./gmail-types";
import type { StatusApi } from "./launch-status";
import { mailChip } from "./mail-chip";
import { getJson, type MailFace, type MailRef, mailFaces, mailRefs } from "./mail-face";
import {
  canRemember,
  changeState,
  type MailLink,
  type MailState,
  mailKey,
  parseKey,
  readState,
  sessionOf,
} from "./mail-state";
import { ReplyWaits } from "./reply-wait";

export const LAUNCHER = "mail";

/** The most threads a column shows. */
export const COLUMN_MAX = 50;

const DEFAULT_UNREAD = "is:unread in:inbox";

/** What one account's mailbox held when it was last read. */
type Mailbox = {
  historyId: string;
  /** The query the unread column was read with; "" when only linked threads were. */
  query: string;
  unread: string[];
  /** Starred mail in the inbox, as in the starred section of Gmail's inbox. */
  starred: string[];
  faces: Map<string, MailFace>;
};

/** How the last read of an account's mail went; "sign-in" is also an account that is not connected. */
export type ReadState = "ok" | "sign-in" | "failed";

/** Why there is no mail to show; null when there is. */
export type Trouble =
  | { kind: "not-connected" }
  | { kind: "signed-out"; account: string }
  | { kind: "failed"; message: string };

export type Columns = {
  unread: MailFace[];
  starred: MailFace[];
  /** Whether Gmail has more than the column shows. */
  more: { unread: boolean; starred: boolean };
};

const message = (caught: unknown): string =>
  caught instanceof Error ? caught.message : String(caught);

export class MailWorld {
  readonly api: ExtensionApi;
  state: MailState = { links: {}, openedAt: 0, waits: [] };
  trouble: Trouble | null = null;
  private readonly boxes = new Map<string, Mailbox>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private running: Promise<void> = Promise.resolve();
  private reads = new Map<string, ReadState>();
  /** When the mail was last read, in epoch ms; 0 before the first time. */
  readAt = 0;
  /** The sessions snoozed until a reply. */
  readonly waits: ReplyWaits;

  constructor(api: ExtensionApi) {
    this.api = api;
    this.waits = new ReplyWaits(this);
  }

  /** Reads the links and the mail, then keeps both current until `stop`. */
  start(): void {
    if (!canRemember(this.api)) return;
    void this.refresh();
    this.arm();
  }

  stop(): void {
    this.stopped = true;
    this.waits.stop();
    if (this.timer !== null) clearInterval(this.timer);
  }

  /** The settings changed: another account, query or pace. */
  settingsChanged(): void {
    if (!canRemember(this.api) || this.stopped) return;
    this.arm();
    void this.refresh();
  }

  private arm(): void {
    if (this.timer !== null) clearInterval(this.timer);
    const asked = Number(this.api.settings?.["refreshSeconds"] ?? 120);
    const seconds = Number.isFinite(asked) ? Math.max(60, asked) : 120;
    this.timer = setInterval(() => void this.refresh(), seconds * 1000);
  }

  /** The account the board shows: the setting's, else the first connected one. */
  connection(): ExtensionConnection | null {
    return pickConnection(this.api);
  }

  client(account: string): GmailClient | null {
    const connection = account === "" ? null : pickConnection(this.api, account);
    if (this.api.connections === undefined || connection === null) return null;
    return gmailClient({
      connections: this.api.connections,
      connection: connection.id,
      account: connection.account,
    });
  }

  /** How the last read of this account's mail went; "failed" when it was not read at all. */
  readOf(account: string): ReadState {
    return this.reads.get(account.toLowerCase()) ?? "failed";
  }

  face(key: string): MailFace | undefined {
    const { account, thread } = parseKey(key);
    return this.boxes.get(account.toLowerCase())?.faces.get(thread);
  }

  /** The two columns of the account in use: a thread that is both is under Starred only. */
  columns(): Columns {
    const box = this.boxes.get((this.connection()?.account ?? "").toLowerCase());
    if (box === undefined) {
      return { unread: [], starred: [], more: { unread: false, starred: false } };
    }
    const faces = (threads: string[]) => threads.flatMap((id) => box.faces.get(id) ?? []);
    const starred = new Set(box.starred);
    return {
      unread: faces(box.unread.filter((id) => !starred.has(id))),
      starred: faces(box.starred),
      more: {
        unread: box.unread.length >= COLUMN_MAX,
        starred: box.starred.length >= COLUMN_MAX,
      },
    };
  }

  /** Whether the account in use has been read at all. */
  loaded(): boolean {
    return this.boxes.has((this.connection()?.account ?? "").toLowerCase());
  }

  /** Reads again when what is in hand is older than `ms`. */
  async fresherThan(ms: number): Promise<void> {
    if (Date.now() - this.readAt > ms) await this.refresh();
  }

  /**
   * Reads the links and the mail again and draws them. One at a time, in
   * order; `force` reads the columns even when the mailbox says it has not
   * changed. Never throws: what went wrong is in `trouble` and the log.
   */
  refresh(force = false): Promise<void> {
    this.running = this.running.then(() => this.readAll(force));
    return this.running;
  }

  private async readAll(force: boolean): Promise<void> {
    if (this.stopped) return;
    this.reads = new Map();
    try {
      this.state = await readState(this.api);
      await loadChosen(this.api);
      this.trouble = await this.readMail(force);
    } catch (caught) {
      this.trouble = { kind: "failed", message: message(caught) };
    }
    if (this.stopped) return;
    await this.waits.check();
    this.readAt = Date.now();
    if (this.trouble?.kind === "failed") {
      this.api.log("refresh_failed", { message: this.trouble.message });
    }
    this.draw();
  }

  /** Tells prifly to ask the board again, where it can. */
  redrawBoard(): void {
    try {
      (this.api as StatusApi).launchChanged?.(LAUNCHER);
    } catch {
      this.api.log("launch_changed_failed");
    }
  }

  /**
   * Shows a change to a mail at once, before Gmail has done it: the card moves
   * between the columns and the board is drawn again. Returns what undoes it,
   * for a change Gmail refuses.
   */
  patch(key: string, change: (face: MailFace) => MailFace): () => void {
    const { account, thread } = parseKey(key);
    const box = this.boxes.get(account.toLowerCase());
    const face = box?.faces.get(thread);
    if (box === undefined || face === undefined) return () => {};
    const was = { face, unread: box.unread, starred: box.starred };
    const next = change(face);
    box.faces = new Map(box.faces).set(thread, next);
    const without = (list: string[]) => list.filter((id) => id !== thread);
    // Only a new star adds a card: a thread's star may sit on a sent message outside the
    // inbox, which the column's query does not find.
    if (!next.starred || !next.inbox) box.starred = without(box.starred);
    else if (!face.starred) box.starred = [...new Set([thread, ...box.starred])];
    box.unread =
      next.unread && next.inbox ? [...new Set([thread, ...box.unread])] : without(box.unread);
    this.draw();
    this.redrawBoard();
    return () => {
      box.faces = new Map(box.faces).set(thread, was.face);
      box.unread = was.unread;
      box.starred = was.starred;
      this.draw();
      this.redrawBoard();
    };
  }

  private async readMail(force: boolean): Promise<Trouble | null> {
    const linked = this.linkedThreads();
    const main = this.connection();
    const own = main?.account.toLowerCase() ?? "";
    // Another account's linked threads only colour their chips: a failure there is not the board's.
    for (const [account, threads] of linked) {
      if (account === own) continue;
      this.noted(account, await this.readBox(account, "", threads, force).catch(() => "failed"));
    }
    if (main === null) return { kind: "not-connected" };
    if (main.state === "needs-sign-in") {
      this.reads.set(own, "sign-in");
      return { kind: "signed-out", account: main.account };
    }
    const query = String(this.api.settings?.["unreadQuery"] ?? "").trim() || DEFAULT_UNREAD;
    const got = await this.readBox(own, query, linked.get(own) ?? [], force);
    this.noted(own, got);
    if (got === null || got.ok) return null;
    return got.kind === "sign-in"
      ? { kind: "signed-out", account: main.account }
      : { kind: "failed", message: failureText(got) };
  }

  /** Keeps how a read of `account` went, for the waits and the Snooze menu. */
  private noted(account: string, got: GmailResult<Mailbox> | "failed" | null): void {
    const how: ReadState =
      got === null || (got !== "failed" && !got.ok && got.kind === "sign-in")
        ? "sign-in"
        : got === "failed" || !got.ok
          ? "failed"
          : "ok";
    this.reads.set(account.toLowerCase(), how);
  }

  /**
   * The threads the sidebar's sessions are linked to, by account, and the
   * threads a session waits for a reply in, linked or not and whether or not
   * its session is in the sidebar; an older session's chip waits.
   */
  private linkedThreads(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    const add = (account: string, thread: string) => {
      const key = account.toLowerCase();
      out.set(key, [...new Set([...(out.get(key) ?? []), thread])]);
    };
    for (const { id } of this.api.sessions()) {
      for (const link of this.state.links[id] ?? []) add(link.account, link.thread);
    }
    for (const wait of this.state.waits) {
      for (const each of wait.threads) add(each.account, each.thread);
    }
    return out;
  }

  private async readBox(
    account: string,
    query: string,
    linked: string[],
    force: boolean,
  ): Promise<GmailResult<Mailbox> | null> {
    const client = this.client(account);
    if (client === null) return null;
    const before = this.boxes.get(account);
    // Read first: a change during the reads below then shows as a new id next time.
    const profile = await getJson(client, "/profile?fields=historyId");
    if (!profile.ok) return profile;
    const historyId = isRecord(profile.value) ? str(profile.value["historyId"]) : "";
    const same = !force && historyId !== "" && before?.historyId === historyId;
    const box =
      same && before.query === query
        ? await withLinked(client, before, linked)
        : await readColumns(client, { historyId, query, linked, before });
    if (box.ok) this.boxes.set(account, box.value);
    return box;
  }

  /** The button's glow and the chips, from what is in hand. */
  draw(): void {
    this.api.flag(LAUNCHER, this.glow());
    const known = Object.entries(this.state.links).filter(
      ([id]) => sessionOf(this.api, id) !== null,
    );
    this.api.show(
      Object.fromEntries(
        known.map(([id, links]) => [
          id,
          links.map((link) => mailChip(link, this.face(mailKey(link.account, link.thread)), id)),
        ]),
      ),
      [],
    );
    this.waits.drawOptions();
  }

  /** Lit by unread mail that came after the board was last opened. */
  private glow(): { tone: "info"; hint: string } | null {
    if (this.trouble !== null && this.trouble.kind !== "failed") return null;
    const { unread, starred } = this.columns();
    const all = [...unread, ...starred.filter((face) => face.unread)];
    if (!all.some((face) => face.unread && face.at > this.state.openedAt)) return null;
    return { tone: "info", hint: `${all.length} unread · ${starred.length} starred` };
  }

  /** The board is open: the mail on it is seen, and the glow goes out until more comes. */
  async opened(): Promise<void> {
    if (this.glow() === null) return;
    const { unread, starred } = this.columns();
    const newest = Math.max(Date.now(), ...[...unread, ...starred].map((face) => face.at));
    await this.change((state) => {
      state.openedAt = newest;
    });
  }

  /** Changes what is remembered, and draws it. */
  async change(change: (state: MailState) => void): Promise<void> {
    this.state = await changeState(this.api, change);
    this.draw();
  }

  /** A link to this mail, with the words its chip shows before Gmail is asked. */
  linkTo(key: string, face: MailFace): MailLink {
    const { account, thread } = parseKey(key);
    return { account, thread, subject: face.subject, from: face.from };
  }
}

/** The mailbox has not changed: only threads linked since are read. */
async function withLinked(
  client: GmailClient,
  before: Mailbox,
  linked: string[],
): Promise<GmailResult<Mailbox>> {
  const missing = linked.filter((thread) => !before.faces.has(thread));
  if (missing.length === 0) return { ok: true, value: before };
  const got = await mailFaces(client, missing);
  if (!got.ok) return got;
  const faces = new Map(before.faces);
  for (const face of got.value) faces.set(face.thread, face);
  return { ok: true, value: { ...before, faces } };
}

async function readColumns(
  client: GmailClient,
  ask: { historyId: string; query: string; linked: string[]; before: Mailbox | undefined },
): Promise<GmailResult<Mailbox>> {
  const none: GmailResult<MailRef[]> = { ok: true, value: [] };
  const [unread, starred] =
    ask.query === ""
      ? [none, none]
      : await Promise.all([
          mailRefs(client, ask.query, COLUMN_MAX),
          mailRefs(client, "is:starred in:inbox", COLUMN_MAX),
        ]);
  if (!unread.ok) return unread;
  if (!starred.ok) return starred;
  const faces = new Map<string, MailFace>();
  for (const ref of [...unread.value, ...starred.value]) {
    const kept = ask.before?.faces.get(ref.thread);
    if (kept !== undefined && kept.historyId === ref.historyId) faces.set(ref.thread, kept);
  }
  const wanted = [...unread.value, ...starred.value].map((ref) => ref.thread);
  const missing = [...new Set([...wanted, ...ask.linked])].filter((thread) => !faces.has(thread));
  const got = await mailFaces(client, missing);
  if (!got.ok) return got;
  for (const face of got.value) faces.set(face.thread, face);
  return {
    ok: true,
    value: {
      historyId: ask.historyId,
      query: ask.query,
      unread: unread.value.map((ref) => ref.thread),
      starred: starred.value.map((ref) => ref.thread),
      faces,
    },
  };
}
