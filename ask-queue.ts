/**
 * The extension's asks of the model, one after another.
 *
 * prifly runs one ask of an extension at a time and answers a second one
 * "capped". The board's judgements (`judge.ts`) and "Find its session"
 * (`find-session.ts`) know nothing of each other, so both ask through here:
 * the later one waits its turn instead of failing.
 */

import type { ExtensionApi, LlmAnswer, LlmRequest } from "@prifly/extension-api";

export type Ask = (request: LlmRequest) => Promise<LlmAnswer>;

export function askQueue(api: ExtensionApi): Ask {
  let tail: Promise<unknown> = Promise.resolve();
  return (request) => {
    const run = tail.then(async (): Promise<LlmAnswer> => {
      if (api.llm === undefined) {
        return { ok: false, code: "no-model", reason: "This prifly cannot ask a model." };
      }
      return await api.llm.ask(request);
    });
    // A failed ask must not keep the next one from running.
    tail = run.catch(() => undefined);
    return run;
  };
}
