/**
 * The model fills in whose move the mails are, a while after the board is
 * drawn.
 *
 * `boardChoices()` never waits for any of this: `consider()` is called from it
 * and returns at once, starting at most one background run. A run reads the
 * newest messages of the mails it asks about, asks once for up to 40 mails,
 * checks what came back, keeps it (in memory and in `api.state`) and, only if
 * a mail's status changed, tells prifly to ask `choices` again. Nobody calls
 * `choices` again by itself, so a run that leaves mails over, or a wait that
 * is about to end, arms one timer that does.
 *
 * What goes to the model: each mail's subject, sender, whether it is starred,
 * its newest 4 messages as text and the sessions' status lines, to the model
 * set for the Balanced tier in prifly's Settings, Models. What comes back is
 * checked here; none of it, and none of what was sent, is ever logged.
 */

import type { ExtensionApi } from "@prifly/extension-api";
import { type Ask, askQueue } from "./ask-queue";
import { parseJudgements } from "./judge-answer";
import { accountOf, askModel, boardStatuses, dueMails, type Outcome, readSome } from "./judge-ask";
import { hasLaunchStatus, type StatusApi } from "./launch-status";
import { type Judged, stockholmDay } from "./mail-status";
import { LAUNCHER, type MailWorld } from "./mail-world";

export { parseAnswer, parseJudgements } from "./judge-answer";
export { MOST_MAILS } from "./judge-ask";

/** The document the answers are kept in. */
export const JUDGEMENTS_DOC = "judgements";

const WAIT_AFTER_ASK = 2 * 60_000;
const WAIT_AFTER_FAILURE = 10 * 60_000;
const WAIT_NO_MODEL = 60 * 60_000;

export type JudgeOptions = {
  world: () => MailWorld | null;
  /** The model, shared with whoever else in the extension asks it (`ask-queue.ts`). */
  ask?: Ask;
  now?: () => number;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

export type Judge = {
  /** What the model last said about this mail (`mailKey`), whatever its key. */
  stored(key: string): Judged | undefined;
  /** The mail is being asked about now: the board says so on its card. */
  asking(key: string): boolean;
  /** Starts a run in the background when some mail is due; never waits for it. */
  consider(): void;
  /** After this nothing is stored, called or armed. */
  stop(): void;
};

/** Whether this prifly lets the extension ask a model and tell the board it changed. */
export function canJudge(api: ExtensionApi): boolean {
  const features = api.features ?? [];
  return (
    hasLaunchStatus(api) &&
    features.includes("llm-ask") &&
    features.includes("state") &&
    api.llm !== undefined &&
    api.state !== undefined &&
    typeof (api as StatusApi).launchChanged === "function"
  );
}

/** How a run ended, and how many mails it asked the model about. */
type Ended = { outcome: Outcome; asked: number };

/** How long to wait after a run, by how it ended. */
function waitAfter(outcome: Outcome): number {
  if (outcome === "ok") return WAIT_AFTER_ASK;
  return outcome === "no-model" || outcome === "not-allowed" ? WAIT_NO_MODEL : WAIT_AFTER_FAILURE;
}

export function createJudge(api: ExtensionApi, options: JudgeOptions): Judge {
  const now = options.now ?? Date.now;
  const ask = options.ask ?? askQueue(api);
  const setTimer =
    options.setTimer ??
    ((run, ms) => {
      const handle = setTimeout(run, ms);
      handle.unref?.();
      return handle;
    });
  const clearTimer =
    options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let memory = new Map<string, Judged>();
  let stopped = false;
  let running = false;
  let timer: unknown = null;
  let nextAllowed = 0;
  let hourLong = false;
  let remembered = false;
  let wanted = false;
  /** The mails (`mailKey`) of the ask under way. */
  let asking = new Set<string>();

  /** `progress`: only the card's "asking" line came or went (prifly ignores the word). */
  const redraw = (why?: "progress"): void => {
    try {
      (api as StatusApi).launchChanged?.(LAUNCHER, why);
    } catch {
      api.log("launch_changed_failed");
    }
  };

  const alive = (at: MailWorld): boolean => !stopped && options.world() === at;

  const persist = async (): Promise<void> => {
    const answers = Object.fromEntries(memory);
    await api.state?.update<unknown>(JUDGEMENTS_DOC, () => ({ answers }));
  };

  const arm = (t: number): void => {
    if (timer !== null || stopped || hourLong) return;
    timer = setTimer(
      () => {
        timer = null;
        if (!stopped) redraw();
      },
      Math.max(0, nextAllowed - t),
    );
  };

  /** Keeps the answers, forgets those of mails that left the board; whether any status changed. */
  const remember = (at: MailWorld, answers: Map<string, Judged>): boolean => {
    const t = now();
    const before = boardStatuses(at, memory, t);
    for (const [mail, answer] of answers) memory.set(mail, answer);
    // Only against a board that is there: an empty one is no reason to forget anything.
    if (before.size > 0) {
      for (const mail of [...memory.keys()]) if (!before.has(mail)) memory.delete(mail);
    }
    const after = boardStatuses(at, memory, t);
    return [...after].some(([mail, status]) => before.get(mail) !== status);
  };

  /** Nothing could be read: tried again after the wait when some mail was left out, the mails still due. */
  const noneRead = (skipped: number): Ended => {
    hourLong = false;
    if (skipped === 0) return { outcome: "nothing", asked: 0 };
    nextAllowed = now() + WAIT_AFTER_FAILURE;
    return { outcome: "threads-failed", asked: 0 };
  };

  /** Keeps what the model said and draws the board again if that changed a status. */
  const keep = async (at: MailWorld, answered: Map<string, Judged>): Promise<void> => {
    const changed = remember(at, answered);
    // Kept in memory already: a store that fails costs only the next start's memory, not the colours.
    await persist().catch(() => api.log("judgements_not_kept"));
    if (changed && alive(at)) redraw();
  };

  /** One run: read, ask, keep what came back. How it ended, and how many mails it asked about. */
  const attempt = async (at: MailWorld, started: number): Promise<Ended> => {
    if (timer !== null) clearTimer(timer);
    timer = null;
    const open = dueMails(at, memory, started).sort(
      (a, b) => b.context.face.at - a.context.face.at,
    );
    const { read, skipped } = await readSome(at.client(accountOf(at) ?? ""), open);
    if (!alive(at)) return { outcome: "nothing", asked: 0 };
    if (read.length === 0) return noneRead(skipped);
    asking = new Set(read.map(({ context }) => context.key));
    redraw("progress");
    const { outcome, answered } = await askModel(ask, stockholmDay(started), read);
    if (!alive(at)) return { outcome, asked: read.length };
    hourLong = outcome === "no-model" || outcome === "not-allowed";
    nextAllowed = now() + waitAfter(outcome);
    // Nothing said, nothing to keep: a failed ask leaves what is kept as it is.
    if (answered.size > 0) await keep(at, answered);
    return { outcome, asked: read.length };
  };

  const run = async (at: MailWorld): Promise<void> => {
    const started = now();
    let ended: Ended = { outcome: "nothing", asked: 0 };
    try {
      ended = await attempt(at, started);
    } finally {
      running = false;
      if (asking.size > 0) {
        asking = new Set();
        if (!stopped) redraw("progress");
      }
      if (!stopped) {
        api.log("judged", {
          mails: ended.asked,
          ms: Math.max(0, now() - started),
          outcome: ended.outcome,
        });
        // Mails left over, or the same ones after a failure: ask again when the wait ends.
        if (alive(at) && dueMails(at, memory, now()).length > 0 && now() < nextAllowed) {
          arm(now());
        }
      }
    }
  };

  const consider = (): void => {
    if (stopped) return;
    if (!remembered) {
      wanted = true;
      return;
    }
    const at = options.world();
    if (at === null || !at.loaded() || accountOf(at) === null) return;
    const t = now();
    if (running || dueMails(at, memory, t).length === 0) return;
    if (t < nextAllowed) {
      arm(t);
      return;
    }
    running = true;
    run(at).catch(() => {
      running = false;
      api.log("judge_crashed");
    });
  };

  // The kept answers are read in the background; until then nothing is asked.
  void (async () => {
    try {
      memory = parseJudgements(await api.state?.get<unknown>(JUDGEMENTS_DOC));
    } catch {
      api.log("judgements_unreadable");
    }
    remembered = true;
    // A board drawn before this wanted a run: it is run now, and what was kept colours it.
    if (stopped || !wanted) return;
    if (memory.size > 0) redraw();
    consider();
  })();

  return {
    stored: (key) => memory.get(key),
    asking: (key) => asking.has(key),
    consider,
    stop() {
      stopped = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
  };
}
