/**
 * A fake of prifly's `api`, for an extension's own tests: everything it is
 * asked to show, log or register is kept to look at, and `api.connections`
 * runs against a fake token endpoint and a fake provider instead of a real
 * account. Copy it into a plugin's `test/` as it is; nothing in it is
 * specific to the template.
 *
 *     const fake = fakeApi({ connections: fakeConnections({ accounts: [ACCOUNT], provider }) });
 *     activate(fake.api);
 *     expect(await fake.callTool("my_tool", {})).toBe("…");
 */

import type {
  ConfirmMail,
  ConfirmSpec,
  Decoration,
  ExtensionApi,
  ExtensionConnection,
  ExtensionConnectionsApi,
  ExtensionFetchOptions,
  ExtensionNeedsSignIn,
  ExtensionPickAnswer,
  ExtensionSession,
  ExtensionStateApi,
  ExtensionTool,
  ExtensionToolContext,
  LauncherFlag,
  SettingValues,
  SnoozeOption,
} from "@prifly/extension-api";

/** A session with the facts of the "session-facts" feature, which the installed types lack. */
export type FactSession = ExtensionSession & { snoozedUntil?: string; archived?: boolean };

/** A connected account the fake knows, with the scopes it was granted. */
export type FakeAccount = { id: string; provider: string; account: string; scopes: string[] };

/** The provider's API: what a request with a live token gets back. */
export type FakeProvider = (request: Request) => Response | Promise<Response>;

/**
 * prifly's side of a grant: which access token each connection gets, and
 * which grants the provider ended. `revoke` makes `fetch` and `token` answer
 * `needsSignIn`, as a revoked or expired grant does; `signIn` revives it.
 */
export class FakeTokenEndpoint {
  private readonly issuedCount = new Map<string, number>();
  private readonly ended = new Set<string>();

  /** A fresh token for the connection, or null when its grant ended. */
  issue(connection: string): string | null {
    if (this.ended.has(connection)) return null;
    const count = (this.issuedCount.get(connection) ?? 0) + 1;
    this.issuedCount.set(connection, count);
    return `token-${connection}-${count}`;
  }

  revoke(connection: string): void {
    this.ended.add(connection);
  }

  revive(connection: string): void {
    this.ended.delete(connection);
  }

  isEnded(connection: string): boolean {
    return this.ended.has(connection);
  }

  /** How many tokens the connection was given. */
  issued(connection: string): number {
    return this.issuedCount.get(connection) ?? 0;
  }
}

export type FakeConnections = {
  connections: ExtensionConnectionsApi;
  endpoint: FakeTokenEndpoint;
  accounts: FakeAccount[];
  /** Every request `fetch` sent to the provider, its `Authorization` header set. */
  requests: Request[];
};

const NO_PROVIDER: FakeProvider = () => new Response("no fake provider", { status: 404 });

/**
 * `api.connections` over fake accounts. `provider` answers what `fetch`
 * sends; `scopes` is what the manifest lets `signIn` ask for, by provider
 * (left out, anything). `signIn` with no `connection` connects a new
 * account `<provider>-<n>@example.com`.
 */
export function fakeConnections(
  options: {
    accounts?: FakeAccount[];
    provider?: FakeProvider;
    scopes?: Record<string, string[]>;
  } = {},
): FakeConnections {
  const accounts = [...(options.accounts ?? [])];
  const endpoint = new FakeTokenEndpoint();
  const requests: Request[] = [];
  const provider = options.provider ?? NO_PROVIDER;

  const find = (id: string): FakeAccount => {
    const account = accounts.find((each) => each.id === id);
    if (account === undefined) throw new Error(`No connection ${id}`);
    return account;
  };
  const needsSignIn = (account: FakeAccount): ExtensionNeedsSignIn => ({
    needsSignIn: { connection: account.id, provider: account.provider, account: account.account },
  });
  const view = (account: FakeAccount): ExtensionConnection => ({
    id: account.id,
    provider: account.provider,
    account: account.account,
    client: "prifly",
    scopes: [...account.scopes],
    state: endpoint.isEnded(account.id) ? "needs-sign-in" : "ok",
  });

  const connections: ExtensionConnectionsApi = {
    list: (wanted) =>
      accounts.filter((each) => wanted === undefined || each.provider === wanted).map(view),
    async fetch(id, request, _options?: ExtensionFetchOptions) {
      const account = find(id);
      const token = endpoint.issue(id);
      if (token === null) return needsSignIn(account);
      // Two calls: Bun types a string and a Request as separate overloads of the constructor.
      const sent = typeof request === "string" ? new Request(request) : new Request(request);
      sent.headers.set("Authorization", `Bearer ${token}`);
      requests.push(sent);
      return await provider(new Request(sent));
    },
    async token(id) {
      const account = find(id);
      const token = endpoint.issue(id);
      return token === null ? needsSignIn(account) : { token };
    },
    async signIn(providerName, scopes, signInOptions) {
      const allowed = options.scopes?.[providerName];
      const refused = scopes.filter((scope) => allowed !== undefined && !allowed.includes(scope));
      if (refused.length > 0) {
        return { ok: false, message: `Not in the manifest: ${refused.join(", ")}` };
      }
      const existing = signInOptions?.connection;
      if (existing !== undefined) {
        const account = find(existing);
        account.scopes = [...new Set([...account.scopes, ...scopes])];
        endpoint.revive(existing);
        return { ok: true, connection: account.id, account: account.account };
      }
      const account: FakeAccount = {
        id: `${providerName}-${accounts.length + 1}`,
        provider: providerName,
        account: `${providerName}-${accounts.length + 1}@example.com`,
        scopes: [...scopes],
      };
      accounts.push(account);
      return { ok: true, connection: account.id, account: account.account };
    },
  };
  return { connections, endpoint, accounts, requests };
}

/** What the extension did with the fake api, to look at in a test. */
export type FakeApi = {
  api: ExtensionApi;
  /** The tools of the last `tools.register`. */
  tools: () => ExtensionTool[];
  /** Calls one registered tool the way a session would; the pick card answers `pick`. */
  callTool: (
    name: string,
    args: Record<string, unknown>,
    pick?: ExtensionPickAnswer,
  ) => Promise<string>;
  shown: { bySession: Record<string, Decoration[]>; statusBar: Decoration[] }[];
  flags: Map<string, LauncherFlag | null>;
  notices: { text: string; tone: string | undefined; session: string | undefined }[];
  logs: { event: string; fields: Record<string, unknown> | undefined }[];
  /** Every `status` line, in order. */
  statuses: string[];
  /** The last `snoozeOptions` map. */
  snoozeOptions: () => Record<string, SnoozeOption[]>;
  /** Every `snooze` call, in order. */
  snoozes: { session: string; snooze: { until: number | null; label?: string } | null }[];
  /** Every `prompt`, in order. */
  prompts: { session: string; text: string }[];
  /** The marks now held, by session: `until` in epoch ms. */
  marks: Map<string, { until: number; label: string | undefined }>;
  /** Makes the next `snooze` calls throw this; null stops. */
  snoozeFails: { error: Error | null };
  /** What `prompt` answers: delivered or not, for every session. */
  delivery: { delivered: boolean };
  /** Sessions the reader woke by hand: the mark is gone. */
  wake: (session: string) => void;
};

/** prifly's two-way mail card (extension API v0.10.0), not yet in the API types. */
export type FakeChooseMail = (
  spec: ConfirmSpec & { mail: ConfirmMail },
) => Promise<"draft" | "send" | null>;

/** prifly's editable mail card (feature "choose-mail-edit"), not yet in the API types. */
export type FakeChooseMailEdit = (
  spec: ConfirmSpec & { mail: ConfirmMail },
) => Promise<{ choice: "draft" | "send"; subject: string; text: string; html?: string } | null>;

/** `api.state`'s documents in `kept`; like prifly's, what comes back is a copy. Logs are not faked. */
export function fakeState(kept: Map<string, string>): ExtensionStateApi {
  let writes: Promise<unknown> = Promise.resolve();
  const read = (name: string) => {
    const text = kept.get(name);
    return text === undefined ? undefined : JSON.parse(text);
  };
  const inOrder = <T>(write: () => Promise<T>): Promise<T> => {
    const next = writes.then(write);
    writes = next.catch(() => undefined);
    return next;
  };
  const state: Partial<ExtensionStateApi> = {
    get: async (name) => read(name),
    set: (name, value) => inOrder(async () => void kept.set(name, JSON.stringify(value))),
    update: (name, change) =>
      inOrder(async () => {
        const next = await change(read(name));
        kept.set(name, JSON.stringify(next));
        return next;
      }),
  };
  return state as ExtensionStateApi;
}

/** A fake `api`; parts left out of `options` are prifly's quiet defaults. */
export function fakeApi(
  options: {
    connections?: ExtensionConnectionsApi;
    settings?: SettingValues;
    folder?: string;
    /** What `api.state` holds, and `features` then has "state"; left out, a prifly without it. */
    state?: Map<string, string>;
    /** The sessions prifly knows; a `snoozedUntil` is read from the marks. */
    sessions?: FactSession[];
    /** Session ids `sessions()` leaves out, though `session(id)` still finds them. */
    unlisted?: Set<string>;
    /** Adds feature "session-facts", so a session carries `snoozedUntil` and `archived`. */
    sessionFacts?: boolean;
    /** Answers `api.confirm`; left out, every confirm is a Cancel. */
    confirm?: (spec: ConfirmSpec) => Promise<boolean>;
    /** Answers `api.chooseMail`, and `features` then has "choose-mail"; left out, a prifly without it. */
    chooseMail?: FakeChooseMail;
    /** Answers `api.chooseMailEdit`, and `features` then has "choose-mail-edit". */
    chooseMailEdit?: FakeChooseMailEdit;
  } = {},
): FakeApi {
  let tools: ExtensionTool[] = [];
  const fake: Omit<FakeApi, "api" | "tools" | "callTool"> = {
    shown: [],
    flags: new Map(),
    notices: [],
    logs: [],
    statuses: [],
    snoozeOptions: () => lastOptions,
    snoozes: [],
    prompts: [],
    marks: new Map(),
    snoozeFails: { error: null },
    delivery: { delivered: true },
    wake: (session) => void fake.marks.delete(session),
  };
  let lastOptions: Record<string, SnoozeOption[]> = {};
  const withMark = (each: FactSession): FactSession => {
    const mark = fake.marks.get(each.id);
    // Like prifly's: a mark is dropped silently when its end passes.
    if (mark !== undefined && mark.until <= Date.now()) fake.marks.delete(each.id);
    return mark === undefined || mark.until <= Date.now()
      ? each
      : { ...each, snoozedUntil: new Date(mark.until).toISOString() };
  };
  const api: ExtensionApi = {
    features: ["settings", "start-session", "session-lookup", "confirm", "status"],
    confirm: options.confirm ?? (async () => false),
    status: (text) => void fake.statuses.push(text),
    ...(options.settings === undefined ? {} : { settings: options.settings }),
    ...(options.connections === undefined ? {} : { connections: options.connections }),
    tools: {
      register: (given) => {
        tools = given;
      },
    },
    show: (bySession, statusBar) => void fake.shown.push({ bySession, statusBar }),
    snoozeOptions: (given) => {
      lastOptions = given;
    },
    flag: (launchId, flag) => void fake.flags.set(launchId, flag),
    notify: (text, notifyOptions) =>
      void fake.notices.push({ text, tone: notifyOptions?.tone, session: notifyOptions?.session }),
    machines: { report: () => undefined },
    onAction: () => undefined,
    onRent: () => undefined,
    sessions: () =>
      (options.sessions ?? [])
        .filter((each) => !options.unlisted?.has(each.id))
        .map(withMark) as ExtensionSession[],
    session: (id) => {
      const found = options.sessions?.find((each) => each.id === id);
      if (found === undefined) return null;
      // Like the host's: a session outside the sidebar's list comes from its history, with no snooze.
      if (options.unlisted?.has(id)) return { ...found, state: "ended" } as ExtensionSession;
      return withMark(found) as ExtensionSession;
    },
    log: (event, fields) => void fake.logs.push({ event, fields }),
    folder: options.folder ?? process.cwd(),
    paths: [],
    git: async () => ({ code: 1, out: "", err: "A fake api runs no git." }),
    accounts: () => [],
    prompt: async (session, text) => {
      fake.prompts.push({ session, text });
      // Like prifly's: a delivered prompt clears the snooze.
      if (fake.delivery.delivered) fake.marks.delete(session);
      return { delivered: fake.delivery.delivered };
    },
    start: async () => ({ started: false, reason: "A fake api starts no session." }),
    snooze: (session, snooze) => {
      if (fake.snoozeFails.error !== null) throw fake.snoozeFails.error;
      fake.snoozes.push({ session, snooze });
      if (snooze === null || snooze.until === null) fake.marks.delete(session);
      else fake.marks.set(session, { until: snooze.until, label: snooze.label });
    },
    dialog: async () => null,
    openUrl: async () => false,
  };
  if (options.state !== undefined) {
    Object.assign(api, {
      features: [...(api.features ?? []), "state"],
      state: fakeState(options.state),
    });
  }
  if (options.sessionFacts === true) {
    Object.assign(api, { features: [...(api.features ?? []), "session-facts"] });
  }
  if (options.chooseMail !== undefined) {
    Object.assign(api, {
      features: [...(api.features ?? []), "choose-mail"],
      chooseMail: options.chooseMail,
    });
  }
  if (options.chooseMailEdit !== undefined) {
    Object.assign(api, {
      features: [...(api.features ?? []), "choose-mail-edit"],
      chooseMailEdit: options.chooseMailEdit,
    });
  }
  const callTool: FakeApi["callTool"] = (name, args, pick = null) => {
    const tool = tools.find((each) => each.name === name);
    if (tool === undefined) throw new Error(`No tool ${name} registered`);
    // No `scratchpad`: a fake session has none, and a tool must not then write into the cwd.
    const ctx: Omit<ExtensionToolContext, "scratchpad"> = {
      session: "fake-session",
      pick: async () => pick,
      signal: new AbortController().signal,
    };
    return tool.call(args, ctx as ExtensionToolContext);
  };
  return { api, tools: () => tools, callTool, ...fake };
}
