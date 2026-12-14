/** Starts the judge and the finder for a world, where this prifly can draw a status and ask a model. */

import { askQueue } from "./ask-queue";
import { createFinder } from "./find-session";
import { canJudge, createJudge } from "./judge";
import { keepJudging, stopJudging } from "./judging";
import type { MailWorld } from "./mail-world";

/** `current` is the world the extension runs now: a result for any other is dropped. */
export function startJudging(world: MailWorld, current: () => MailWorld | null): void {
  if (!canJudge(world.api)) return;
  const ask = askQueue(world.api);
  keepJudging(world, {
    judge: createJudge(world.api, { world: current, ask }),
    finder: createFinder(world.api, { world: current, ask }),
  });
}

export { stopJudging };
