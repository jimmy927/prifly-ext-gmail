/**
 * The Gmail extension: what prifly imports. `activate` is given the api,
 * registers the Gmail tools every session can use (`tools.ts`), keeps the
 * status line current (`status.ts`) and reads the mail for the board and the
 * sessions' chips (`mail-world.ts`). The other exports are what prifly calls
 * for the launcher "From a Gmail mail…" and a mail's menu. Types come from
 * `@prifly/extension-api` with `import type`, so nothing of it is loaded at
 * run time.
 */

import type {
  ActionPicked,
  ExtensionApi,
  Launch,
  LaunchBoard,
  LaunchChoice,
  LaunchItem,
} from "@prifly/extension-api";
import { boardChoices } from "./board";
import { startJudging, stopJudging } from "./judging-start";
import { launchMail, linkMail, openMail } from "./launcher";
import { runAction } from "./mail-actions";
import { MailWorld } from "./mail-world";
import { ENTRY } from "./reply-wait";
import { startStatus } from "./status";
import { gmailTools } from "./tools";

let world: MailWorld | null = null;

function here(): MailWorld {
  if (world === null) throw new Error("The Gmail extension is not running.");
  return world;
}

export function activate(given: ExtensionApi): () => void {
  const mail = new MailWorld(given);
  world = mail;
  const status = startStatus(given);
  const getApi = () => world?.api ?? null;
  const onSignedIn = () => {
    status.refresh();
    mail.settingsChanged();
  };
  // Absent on an older prifly: optional, like every part added after the first version.
  given.tools?.register(gmailTools(getApi, { onSignedIn, getWorld: () => world }));
  given.onSettings?.(onSignedIn);
  mail.start();
  startJudging(mail, () => world);
  given.log("activated");
  return () => {
    status.stop();
    stopJudging(mail);
    mail.stop();
    if (world === mail) world = null;
  };
}

/** The board: unread and starred mail, or the one step that is missing. */
export function choices(_launchId: string, query: string): Promise<LaunchChoice[] | LaunchBoard> {
  return boardChoices(here(), query);
}

/** One mail thread, read whole. */
export function open(_launchId: string, key: string): Promise<LaunchItem> {
  return openMail(here(), key);
}

export function launch(
  _launchId: string,
  key: string,
  input: string,
  how?: { again: boolean },
): Promise<Launch> {
  return launchMail(here(), key, input, how?.again === true);
}

/** The session that mail became: the mail stays on its banner. */
export function launched(_launchId: string, key: string, sessionId: string): Promise<void> {
  return linkMail(here(), key, sessionId);
}

/** An item of a mail's menu, on the board or on a session's chip. */
export function action(key: string, actionId: string, picked?: ActionPicked): Promise<string> {
  return runAction(here(), key, actionId, picked);
}

/** The reader chose "Until reply" in a session's Snooze menu: it sleeps until somebody writes in its mail. */
export function snooze(entryId: string, sessionId: string): Promise<void> {
  if (entryId !== ENTRY) throw new Error(`Gmail has no Snooze entry ${entryId}.`);
  return here().waits.start(sessionId);
}
