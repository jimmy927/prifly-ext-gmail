/**
 * The part of prifly's "launch-status" feature (`status` on a `LaunchChoice`
 * and `api.launchChanged`) that the published `@prifly/extension-api` v0.19.0
 * does not have yet: its source in prifly has them, its tag does not.
 *
 * Types only, and only what this extension uses. Once a tag carries them,
 * delete this file and import the types from the package.
 */

import type { DecorationTone, ExtensionApi, LaunchChoice } from "@prifly/extension-api";

/** Where a mail stands: the board tints the card in `tone` and says `text` under the title. */
export type LaunchStatus = { tone: DecorationTone; text: string; busy?: boolean };

/** Whether this prifly draws a spinner on a status that says `busy`; an older one refuses the item. */
export const hasBusyStatus = (api: ExtensionApi): boolean =>
  api.features?.includes("launch-status-busy" as never) === true;

/** A board card that may carry a status. */
export type StatusChoice = LaunchChoice & { status?: LaunchStatus };

/** The api where prifly has "launch-status": it can be told the board changed. */
export type StatusApi = ExtensionApi & { launchChanged?(launchId: string, why?: "progress"): void };

/** Whether this prifly draws a card's status. */
export const hasLaunchStatus = (api: ExtensionApi): boolean =>
  api.features?.includes("launch-status") === true;
