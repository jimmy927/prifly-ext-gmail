/**
 * `gmail_link`: the calling session says which mail thread it works on, and
 * the mail then shows on its banner. It changes only what prifly remembers,
 * never the mailbox, so there is no confirm card.
 */

import type { ExtensionApi, ExtensionTool } from "@prifly/extension-api";
import { failureText } from "./gmail";
import { mailFace } from "./mail-face";
import { addLink, canRemember, mailKey, removeLink } from "./mail-state";
import type { MailWorld } from "./mail-world";
import { schema, text, withGmail } from "./tool-kit";

const TOO_OLD = "Not linked: this prifly cannot keep links between sessions and mail. Update it.";

export function linkTool(
  getApi: () => ExtensionApi | null,
  getWorld: () => MailWorld | null,
): ExtensionTool {
  return {
    name: "gmail_link",
    description:
      "Links this session to the Gmail thread it works on, so the mail shows on the session's banner and turns blue when a new message comes; `unlink: true` takes it off again. Changes only what prifly shows, never the mailbox.",
    inputSchema: schema(
      {
        thread_id: { type: "string", description: "From gmail_search." },
        unlink: { type: "boolean", description: "Take the link away instead (default false)." },
      },
      ["thread_id"],
    ),
    async call(args, ctx) {
      const world = getWorld();
      const thread = text(args, "thread_id");
      if (thread === "") return "thread_id is required.";
      if (world !== null && !canRemember(world.api)) return TOO_OLD;
      return await withGmail(getApi(), args, async ({ client, account }) => {
        if (world === null) return TOO_OLD;
        if (args["unlink"] === true) {
          await world.change((state) => removeLink(state, ctx.session, { account, thread }));
          return "This session is no longer linked to that mail.";
        }
        const face = await mailFace(client, thread);
        if (!face.ok) return failureText(face);
        const link = world.linkTo(mailKey(account, thread), face.value);
        await world.change((state) => addLink(state, ctx.session, link));
        void world.refresh();
        return `This session is linked to “${link.subject}” from ${link.from}.`;
      });
    },
  };
}
