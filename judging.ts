/**
 * The judge and the finder of one running extension, kept beside its world so
 * that the board and a mail's menu reach them without the world knowing of
 * either. Only where prifly can draw a status and ask a model: elsewhere there
 * is none and the board is as it always was.
 */

import type { Finder } from "./find-session";
import type { Judge } from "./judge";
import type { MailWorld } from "./mail-world";

export type Judging = { judge: Judge; finder: Finder };

const running = new WeakMap<MailWorld, Judging>();

export function keepJudging(world: MailWorld, judging: Judging): void {
  running.set(world, judging);
}

export function stopJudging(world: MailWorld): void {
  const judging = running.get(world);
  judging?.judge.stop();
  judging?.finder.stop();
  running.delete(world);
}

export const judgingOf = (world: MailWorld): Judging | null => running.get(world) ?? null;
