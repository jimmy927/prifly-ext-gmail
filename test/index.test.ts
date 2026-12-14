import { afterEach, expect, test } from "bun:test";
import type { ExtensionModule } from "@prifly/extension-api";
import * as extension from "../index";
import manifest from "../prifly-extension.json";
import { world } from "./world";

// The module is what prifly imports: it must fit the contract as a whole.
const module: ExtensionModule = extension;

let stop: (() => void) | undefined;
afterEach(() => stop?.());

test("activate registers the Gmail tools, every one named gmail_*", () => {
  const w = world();
  stop = w.stop;
  expect(w.fake.tools().map((tool) => tool.name)).toEqual([
    "gmail_search",
    "gmail_thread",
    "gmail_labels",
    "gmail_draft_reply",
    "gmail_new_draft",
    "gmail_send",
    "gmail_reply",
    "gmail_forward",
    "gmail_label_create",
    "gmail_label_threads",
    "gmail_archive",
    "gmail_mark",
    "gmail_trash",
    "gmail_api",
    "gmail_api_docs",
    "gmail_link",
    "gmail_sign_in",
  ]);
  for (const tool of w.fake.tools()) expect(tool.inputSchema["type"]).toBe("object");
  expect(w.fake.logs).toEqual([{ event: "activated", fields: undefined }]);
  expect(typeof module.activate).toBe("function");
});

test("the module answers the launcher and a mail's menu", () => {
  expect(Object.keys(extension).sort()).toEqual([
    "action",
    "activate",
    "choices",
    "launch",
    "launched",
    "open",
    "snooze",
  ]);
});

test("the manifest has the mail launcher and asks for gmail.modify and gmail.send", () => {
  expect(manifest.launch.map((each) => [each.id, each.icon])).toEqual([["mail", "gmail"]]);
  expect(manifest.connections.flatMap((each) => each.scopes)).toEqual([
    "https://www.googleapis.com/auth/gmail.modify",
    "https://www.googleapis.com/auth/gmail.send",
  ]);
});

test("the manifest has the Until reply snooze entry, at version 0.4.0", () => {
  expect(manifest.snooze).toEqual([{ id: "reply", label: "Until reply", icon: "gmail" }]);
  expect(manifest.version).toBe("0.4.0");
});

test("stopping makes the tools answer that no account is connected", async () => {
  const w = world();
  w.stop();
  expect(await w.call("gmail_search", { query: "x" })).toContain("No Google account is connected");
});
