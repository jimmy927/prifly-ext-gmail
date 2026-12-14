/**
 * What prifly calls for the launcher: list the board, open a mail, start a
 * session from it, and remember which session it became. The module's
 * exports in `index.ts` hand over to these.
 */

import type { Launch, LaunchItem } from "@prifly/extension-api";
import { isSetupRow, runSetup } from "./board";
import { failureText, type GmailClient } from "./gmail";
import type { GmailThread } from "./gmail-types";
import { mailFace, short } from "./mail-face";
import { mailItem, threadPictures } from "./mail-item";
import { mailLaunch } from "./mail-prompt";
import { addLink, parseKey, sessionsOf } from "./mail-state";
import type { MailWorld } from "./mail-world";

type Opened = { client: GmailClient; account: string; id: string; thread: GmailThread };

async function read(world: MailWorld, key: string): Promise<Opened> {
  const { account, thread: id } = parseKey(key);
  const client = world.client(account);
  if (client === null) throw new Error(`${account || "That account"} is not connected in prifly.`);
  const got = await client.thread(id);
  if (!got.ok) throw new Error(failureText(got));
  return { client, account, id, thread: got.value };
}

export async function openMail(world: MailWorld, key: string): Promise<LaunchItem> {
  const { client, account, id, thread } = await read(world, key);
  return mailItem(account, id, thread, await threadPictures(client, thread));
}

/**
 * A mail as a session starts from it. One that already has a session starts
 * another only when the reader answered the row that asks, or asked for it
 * from that session (`again`).
 */
export async function launchMail(
  world: MailWorld,
  key: string,
  input: string,
  again: boolean,
): Promise<Launch> {
  if (isSetupRow(key)) return { prompt: "", message: await runSetup(world, key) };
  const [already] = sessionsOf(world.api, world.state, key);
  if (already !== undefined && input === "" && !again) {
    const subject = short(world.face(key)?.subject ?? "This mail", 60);
    return {
      prompt: "",
      message: `“${subject}” is already a session: “${already.title}”. Pick it on the board to start another one anyway.`,
    };
  }
  const { client, account, id, thread } = await read(world, key);
  const pictures = await threadPictures(client, thread);
  const cwd = String(world.api.settings?.["cwd"] ?? "").trim();
  world.api.log("launch", { thread: id, pictures: pictures.length });
  return mailLaunch(account, id, thread, pictures, cwd);
}

/** Links the mail to a session, reading its subject and sender when the board does not have them. */
export async function linkMail(world: MailWorld, key: string, session: string): Promise<void> {
  const { account, thread } = parseKey(key);
  const client = world.client(account);
  const known = world.face(key);
  const got = known === undefined && client !== null ? await mailFace(client, thread) : null;
  const face = known ?? (got?.ok ? got.value : undefined);
  const link =
    face === undefined
      ? { account, thread, subject: "(no subject)", from: account }
      : world.linkTo(key, face);
  await world.change((state) => addLink(state, session, link));
  void world.refresh();
}
