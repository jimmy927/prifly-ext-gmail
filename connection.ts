/**
 * Which Google connection a Gmail call uses, and the words for the ways it
 * can fail. A failure is text a tool returns, never a throw.
 */

import type { ExtensionApi, ExtensionConnection } from "@prifly/extension-api";

export const NO_CONNECTION =
  "No Google account is connected for Gmail: connect one in prifly's Vault → Connections.";

export function signInText(account: string): string {
  return `The Gmail grant for ${account} ended: sign in again in prifly's Vault → Connections.`;
}

export function httpText(status: number, account: string, body: string): string {
  const said = `Gmail answered ${status} for ${account}: ${body.slice(0, 300)}`;
  // A grant from before sending and labelling was added: approving the scopes again fixes it.
  return status === 403 && /insufficient.*scope/i.test(body)
    ? `${said}\nThe Google grant for ${account} only allows reading and drafting: run gmail_sign_in so the reader approves sending and labelling, then try again.`
    : said;
}

/** Among connections of one address: the working one with the most scopes first. */
export const byUse = (one: ExtensionConnection, other: ExtensionConnection): number =>
  Number(other.state === "ok") - Number(one.state === "ok") ||
  other.scopes.length - one.scopes.length;

const CHOSEN_DOC = "account";
/** The account the reader picked on the board, by api: kept in `api.state`, read here without waiting. */
const chosen = new WeakMap<ExtensionApi, string>();

/** Reads the account picked on the board from the state; called before each read of the mail. */
export async function loadChosen(api: ExtensionApi): Promise<void> {
  const got = await api.state?.get<unknown>(CHOSEN_DOC);
  chosen.set(api, typeof got === "string" ? got : "");
}

/** Remembers the account the board uses from now on. */
export async function chooseAccount(api: ExtensionApi, account: string): Promise<void> {
  chosen.set(api, account);
  await api.state?.set(CHOSEN_DOC, account);
}

/**
 * The connected account to use: the `account` argument, else the one picked on
 * the board, else the `account` setting, else the first.
 */
export function pickConnection(api: ExtensionApi, account?: string): ExtensionConnection | null {
  const all = api.connections?.list("google") ?? [];
  const find = (email: string) =>
    all.filter((each) => each.account.toLowerCase() === email).sort(byUse)[0];
  if (account !== undefined && account.trim() !== "")
    return find(account.trim().toLowerCase()) ?? null;
  const picked = find((chosen.get(api) ?? "").toLowerCase());
  if (picked !== undefined) return picked;
  const setting = api.settings?.["account"];
  const wanted = (typeof setting === "string" ? setting : "").trim().toLowerCase();
  if (wanted === "") return all[0] ?? null;
  return find(wanted) ?? null;
}
