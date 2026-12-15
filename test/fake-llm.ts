/** A fake model for the extension to ask, and the features of a prifly that has one. */

import type { ExtensionApi, LlmAnswer, LlmRequest } from "@prifly/extension-api";
import { SYSTEM } from "../judge-prompt";

export const ok = (text: string): LlmAnswer => ({
  ok: true,
  text,
  model: "fake-model",
  backend: "claude",
});

export const refused = (code: "no-model" | "not-allowed" | "capped" | "failed"): LlmAnswer => ({
  ok: false,
  code,
  reason: "No.",
});

export type FakeLlm = {
  /** Every ask the extension made, in order. */
  requests: LlmRequest[];
  /** What the model answers; swap it in a test. */
  reply: (request: LlmRequest) => LlmAnswer | Promise<LlmAnswer>;
  /** The launcher ids the extension told prifly to ask again, in order. */
  changed: string[];
  /** The redraws that only show or clear "asking the model" on a card. */
  progress: string[];
  /** How many asks are under way now, and the most there were at once: prifly allows one. */
  active: number;
  maxActive: number;
};

/** Says "none" about every mail and finds no session. */
export const quiet = (request: LlmRequest): LlmAnswer => {
  if (request.system !== SYSTEM) return ok(JSON.stringify({ session: "" }));
  const input = JSON.parse(request.prompt) as { mails: { mail: string }[] };
  const mails = input.mails.map((each) => ({ mail: each.mail, move: "none", line: "" }));
  return ok(JSON.stringify({ mails }));
};

export const fakeLlm = (reply: FakeLlm["reply"] = quiet): FakeLlm => ({
  requests: [],
  reply,
  changed: [],
  progress: [],
  active: 0,
  maxActive: 0,
});

/** The finder's answer: the session with this title, or "" for none; the judge's asks get "none". */
export const finds =
  (title: string) =>
  (request: LlmRequest): LlmAnswer => {
    if (request.system === SYSTEM) return quiet(request);
    const input = JSON.parse(request.prompt) as { sessions: { id: string; title: string }[] };
    const found = input.sessions.find((each) => each.title === title);
    return ok(JSON.stringify({ session: found?.id ?? "" }));
  };

/** The input of an ask of the finder. */
export type Found = {
  mail: {
    subject: string;
    from: string;
    starred: boolean;
    messages: { by: string; text: string }[];
  };
  sessions: {
    id: string;
    title: string;
    folder: string;
    branch: string;
    done: string[];
    next: string[];
    blocked: string[];
    onMails: string[];
  }[];
};

/** The finder's asks, as opposed to the judge's. */
export const findAsks = (llm: FakeLlm): LlmRequest[] =>
  llm.requests.filter((each) => each.system !== SYSTEM);

export type Said = [move: string, line: string];

/** The judge's answer from what is said about each subject; a subject not in the table is "none". */
export const bySubject =
  (table: Record<string, Said>) =>
  (request: LlmRequest): LlmAnswer => {
    const input = JSON.parse(request.prompt) as { mails: { mail: string; subject: string }[] };
    const mails = input.mails.map((each) => {
      const [move, line] = table[each.subject] ?? ["none", ""];
      return { mail: each.mail, move, line };
    });
    return ok(JSON.stringify({ mails }));
  };

/** The input of an ask of the judge. */
export type Sent = {
  today: string;
  mails: {
    mail: string;
    subject: string;
    from: string;
    starred: boolean;
    messages: { by: string; at: string; text: string }[];
    sessions: { title: string; state: string }[];
  }[];
};

export const sentOf = (request: LlmRequest | undefined): Sent => {
  if (request === undefined) throw new Error("no ask was made");
  return JSON.parse(request.prompt) as Sent;
};

/** The judge's asks, as opposed to the finder's. */
export const judgeAsks = (llm: FakeLlm): LlmRequest[] =>
  llm.requests.filter((each) => each.system === SYSTEM);

export type Prifly = { launchStatus?: boolean; llmAsk?: boolean; sessionFacts?: boolean };

/** Gives the api the features of a newer prifly, and `llm` and `launchChanged` where it has them. */
export const prifly =
  (llm: FakeLlm, has: Prifly = {}) =>
  (api: ExtensionApi): void => {
    const { launchStatus = true, llmAsk = true, sessionFacts = true } = has;
    const features = [
      ...(api.features ?? []),
      ...(launchStatus ? ["launch-status"] : []),
      ...(llmAsk ? ["llm-ask"] : []),
      ...(sessionFacts ? ["session-facts"] : []),
    ];
    Object.assign(api, { features });
    if (llmAsk) {
      Object.assign(api, {
        llm: {
          ask: async (request: LlmRequest) => {
            llm.requests.push(request);
            llm.maxActive = Math.max(llm.maxActive, ++llm.active);
            try {
              return await llm.reply(request);
            } finally {
              llm.active--;
            }
          },
        },
      });
    }
    if (launchStatus) {
      Object.assign(api, {
        launchChanged: (id: string, why?: string) =>
          void (why === "progress" ? llm.progress : llm.changed).push(id),
      });
    }
  };

export type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };

export function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
