/** A fake prifly with a fake Gmail behind its Google connections, for the tests. */

import type { ConfirmSpec, ExtensionToolContext, SettingValues } from "@prifly/extension-api";
import { activate } from "../index";
import {
  type FactSession,
  type FakeAccount,
  type FakeChooseMailEdit,
  fakeApi,
  fakeConnections,
} from "./fake-api";
import { type FakeGmail, fakeGmail, SELF } from "./fake-gmail";

export const SCOPES = [
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.send",
];

/** The tools that propose a mail, and so take `names`. */
const MAIL_TOOLS = [
  "gmail_send",
  "gmail_new_draft",
  "gmail_reply",
  "gmail_draft_reply",
  "gmail_forward",
];

export const FIRST_ACCOUNT: FakeAccount = {
  id: "g-1",
  provider: "google",
  account: SELF,
  scopes: SCOPES,
};

export const SECOND_ACCOUNT: FakeAccount = {
  id: "g-2",
  provider: "google",
  account: "second@example.com",
  scopes: SCOPES,
};

/** A confirm card the extension showed, and how many write requests had gone out before it. */
export type Shown = { spec: ConfirmSpec; writesBefore: number };

export function world(
  options: {
    accounts?: FakeAccount[];
    settings?: SettingValues;
    folder?: string;
    /** What prifly keeps for the extension; left out, a prifly without `api.state`. */
    state?: Map<string, string>;
    sessions?: FactSession[];
    /** Gives prifly the "session-facts" feature. */
    sessionFacts?: boolean;
    /** Sessions the sidebar's list leaves out, though prifly still finds them by id. */
    unlisted?: Set<string>;
    /** Changes the mailbox before the extension starts. */
    mailbox?: (gmail: FakeGmail) => void;
    /** What the reader answers on every confirm card (default: Confirm). */
    confirm?: boolean;
    /**
     * What the reader picks on every two-way mail card: given (null for
     * Cancel), prifly has "choose-mail"; left out, a prifly without it.
     */
    choose?: "draft" | "send" | null;
    /**
     * What the reader does on every editable mail card, given the mail the
     * card shows (null for Cancel); given, prifly has "choose-mail-edit".
     */
    edit?: FakeChooseMailEdit;
    /** Changes the api before the extension starts: the features of a newer prifly, say. */
    extend?: (api: ReturnType<typeof fakeApi>["api"]) => void;
  } = {},
) {
  const gmail: FakeGmail = fakeGmail();
  options.mailbox?.(gmail);
  const connections = fakeConnections({
    accounts: options.accounts ?? [FIRST_ACCOUNT],
    provider: gmail.provider,
  });
  /** The requests that could change the mailbox: everything but GET. */
  const writes = () => connections.requests.filter((each) => each.method !== "GET");
  const confirms: Shown[] = [];
  /** The two-way mail cards shown, apart from the confirm cards. */
  const chooses: Shown[] = [];
  const { choose, edit } = options;
  const fake = fakeApi({
    connections: connections.connections,
    ...(options.settings === undefined ? {} : { settings: options.settings }),
    ...(options.folder === undefined ? {} : { folder: options.folder }),
    ...(options.state === undefined ? {} : { state: options.state }),
    ...(options.sessions === undefined ? {} : { sessions: options.sessions }),
    ...(options.unlisted === undefined ? {} : { unlisted: options.unlisted }),
    ...(options.sessionFacts === undefined ? {} : { sessionFacts: options.sessionFacts }),
    confirm: async (spec) => {
      confirms.push({ spec, writesBefore: writes().length });
      return options.confirm ?? true;
    },
    ...(choose === undefined
      ? {}
      : {
          chooseMail: async (spec) => {
            chooses.push({ spec, writesBefore: writes().length });
            return choose;
          },
        }),
    ...(edit === undefined
      ? {}
      : {
          chooseMailEdit: async (spec) => {
            chooses.push({ spec, writesBefore: writes().length });
            return await edit(spec);
          },
        }),
  });
  options.extend?.(fake.api);
  const stop = activate(fake.api);

  /**
   * Calls a tool as a session would; `scratchpad` is the extra property prifly is adding. A mail
   * tool gets `names: []` unless the arguments carry `names`, since most tests are not about
   * names; `callAsIs` leaves the arguments alone.
   */
  const call = (name: string, args: Record<string, unknown>, scratchpad?: string) =>
    callAsIs(
      name,
      MAIL_TOOLS.includes(name) && !("names" in args) ? { ...args, names: [] } : args,
      scratchpad,
    );

  const callAsIs = (name: string, args: Record<string, unknown>, scratchpad?: string) => {
    const tool = fake.tools().find((each) => each.name === name);
    if (tool === undefined) throw new Error(`No tool ${name}`);
    // The api types `scratchpad` as always there; a test without one leaves it out, as an old prifly does.
    const ctx = {
      session: "s1",
      pick: async () => null,
      signal: new AbortController().signal,
      ...(scratchpad === undefined ? {} : { scratchpad }),
    } as ExtensionToolContext;
    return tool.call(args, ctx);
  };

  return { gmail, connections, fake, call, callAsIs, stop, confirms, chooses, writes };
}
