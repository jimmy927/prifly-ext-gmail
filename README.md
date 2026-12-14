# prifly-ext-gmail

A prifly extension that puts your unread and starred Gmail one click from the
session list, links mail to sessions, and gives every Claude session tools to
search, read, draft, send, label, archive and trash Gmail, through your Google
account. Reading runs at once. Every change a session makes to the mailbox
first shows you a confirm card with exactly what will happen (the recipients,
subject, text and files of a mail, or the threads and the change), and only
happens when you confirm. Cancel, and the tool answers "Not done: you cancelled" and nothing is written.

![The Gmail confirm card in prifly: a draft reply to Ada Lovelace with the recipients, subject and text, and the buttons Save as draft, Send now and Cancel](docs/screenshot.png)

*The confirm card a mail shows before anything is sent. The people and text are invented.*

## The board

**From a Gmail mail…**, beside New session, opens a board with two columns:
**Unread** (the `unreadQuery` setting) and **Starred**, the newest 50 threads of
each. A thread that is both is under Starred, with a blue stripe for unread.
The button glows when unread mail has come since you last opened the board.

Click a mail to read the whole thread, without the history each reply quotes
and without loading anything from the web. **Start a session** fills in the New
session form: the prompt holds the thread, marked as data and not instructions,
and up to 20 of its pictures go with it. Neither marks the mail as read.

The mail then stays on that session as a chip, "Ada: Plans for Tuesday", which
turns blue and says "New:" while the thread has an unread message. Click it to
open the thread in prifly. **Link to session…** in a mail's menu does the same
for a session that already exists, and a session links itself with
`gmail_link`. A mail can be on several sessions and a session can have several
mails. The links are in prifly's database (`api.state`), not in Gmail.

The menu of a mail, on the board and on the chip, also stars it or removes the
star, marks it as read and archives it. These happen at once, with no confirm
card: the click is yours.

The board and the chips need a prifly with `api.state`; an older one gets the
tools only. While the mailbox has not changed, a refresh is one small request.

Settings → Extensions
shows one status line, read at start and every 15 minutes: "Connected as
ada@example.com · 3 unread · 12 labels" (unread inbox threads, your own
labels), or what is wrong with the sign-in.

## What it needs

A prifly with `api.confirm` and `api.status` (extension API v0.6.0; on an
older prifly every write answers that it cannot ask, and nothing is written), and a Google connection in
prifly's Vault → Connections with these scopes:

- `https://www.googleapis.com/auth/gmail.modify`
- `https://www.googleapis.com/auth/gmail.send`

A connection made for an older version holds only `gmail.readonly` and
`gmail.compose`: reading and drafting still work, the status line says
"read-only", and `gmail_sign_in` (ask any session to sign in to Gmail) asks
you to approve the new scopes once.

Your own Google client works. Its Google project must be In production,
otherwise Google ends the grant every 7 days and you sign in again.

prifly holds the token and adds it to each request, so the extension never
keeps one.

## The tools

Each takes an optional `account` (the Google account's email, when several are
connected). Without it the extension uses the `account` setting, else the first
connected Google account.

Reads, at once:

| Tool | What it does |
|---|---|
| `gmail_search` `{ query, max }` | Gmail search; one line per thread: `thread_id \| N msg \| date \| from \| subject` |
| `gmail_thread` `{ thread_id }` | The whole thread as Markdown, oldest first; saves `thread.md` and every attachment (up to 25 MB each) in the session's scratchpad (else in the extension's own `threads/<id>/` folder, which is git-ignored; with neither, nothing is saved) and lists the paths |
| `gmail_labels` | Every label: `id \| name \| system or user` |
| `gmail_api_docs` `{ method }` | Gmail's own API reference, from its discovery document: every method, or one method's parameters and request and response fields |

`gmail_link` `{ thread_id, unlink }` links the calling session to a thread, or
takes the link off. It changes only what prifly shows, so it has no card.

Changes, each after a confirm card:

| Tool | What it does |
|---|---|
| `gmail_draft_reply` `{ thread_id, body, html, inline_images, attachments, all, replace_draft_id, names, not_names }` | A threaded reply draft (`Re:`, In-Reply-To, References); `all` (default true) keeps everyone else on Cc; `replace_draft_id` rewrites the whole draft (text, pictures and files) instead of adding one |
| `gmail_new_draft` `{ to, cc, subject, body, html, inline_images, attachments, names, not_names }` | A new draft |
| `gmail_send` `{ to, cc, bcc, subject, body, html, inline_images, attachments, names, not_names }` | Sends a new mail; `attachments` are absolute paths of local files (25 MB in all, pictures included) |
| `gmail_reply` `{ thread_id, body, html, inline_images, attachments, all, names, not_names }` | Sends a reply in the thread, to its last message, as `gmail_draft_reply` addresses it |
| `gmail_forward` `{ thread_id, message_id, to, cc, bcc, note, include_attachments, attachments, names, not_names }` | Forwards a message (the thread's last, or `message_id`) with a note, its own attachments and any local files |
| `gmail_label_create` `{ name }` | Creates a label |
| `gmail_label_threads` `{ thread_ids, add, remove }` | Adds and removes labels, by name or id, on whole threads |
| `gmail_archive` `{ thread_ids }` | Takes threads out of the inbox |
| `gmail_mark` `{ thread_ids, read }` | Marks threads read (default) or unread |
| `gmail_trash` `{ thread_ids }` | Moves threads to the trash |
| `gmail_api` `{ method, path, query, body }` | Any Gmail REST call below `gmail/v1/users/me`; a GET runs at once, any other method shows the exact request first (a `raw` mail decoded). It never sends: a path ending in `send` (`/messages/send`, `/drafts/send`) is refused without a card |

The five mail tools (`gmail_draft_reply`, `gmail_new_draft`, `gmail_send`,
`gmail_reply`, `gmail_forward`) only propose a mail. Where prifly has the
two-way mail card (`api.features` has "choose-mail", extension API v0.10.0),
the reader chooses there to save it as a draft or send it now, whatever the
tool is called, and the tool's answer says which they chose ("The reader
saved it as a draft: …" / "The reader sent it: …"); Cancel writes nothing. A
`gmail_draft_reply` with `replace_draft_id` that the reader sends is updated
and then sent through `drafts/send`, so it leaves Drafts and goes out once. On
an older prifly the confirm card does what the tool's name says.

### Names need a written source

The reader dictates to sessions, so names in a mail are often misspelled. Every
mail tool therefore takes `names` (required, `[]` when the mail has none):
`{ name, source }` entries whose `source` is `{ kind: "mail", id }` (a thread or
message id the tool opens and checks), `{ kind: "other", where }` (a record,
event, profile or page outside the mailbox; `where` must say which, and the
code only requires it to be non-empty) or `{ kind: "reader" }` (the reader
picked the spelling). `not_names` lists capitalised words that are no person's
name. A mail with a problem is refused with "Not done: …" listing every problem
at once, before any card, and nothing is written.

A mail source proves a name through the display name of any From header (the
reader's own included), and, for a message the reader did not write, its To and
Cc display names and the body its sender wrote, without quoted history. Never
through the body, subject or recipients of the reader's own mail or a draft.
Words match whole, in Unicode NFC, ignoring case but not diacritics (Goran is
not Göran); a full name is adjacent words or "Surname, First"; hyphens and
apostrophes stay inside a name. A mismatch names what was looked for, where,
and a close spelling there as a candidate to check. A source that cannot be
read is refused, never taken as verified. For a reply or forward, the From
names of the thread being answered count without an entry.

The tool also scans what the session wrote (the subject of a new mail, the
body, the `html`'s visible text, a forward's note and the display names in
`to`/`cc`/`bcc`, never the forwarded text, the thread's own recipients or an
inherited subject) and every capitalised word must be covered by `names`, the
thread's From names or `not_names`; genitive endings (`Annas`, `Anna's`,
`Lars'`) are allowed. URLs, addresses, `[image:…]` markers, words with digits,
all-caps acronyms and weekdays and months (Swedish, English, German) are
skipped, and at the start of a sentence or line also the function words,
greetings and sign-offs in `FUNCTION_WORDS` (`names.ts`), so a name after
"Hej" or one that starts a sentence is still caught. A listed name that is in
no text is ignored. What the reader edits on the card is not checked.

Addresses, links and bare domains in a source (a sender's body, or a display name that is only an address) are no evidence; they separate the words around them.

Full names must belong together: each run of two or more adjacent capitalised words (spaces only; `not_names` words and skipped words end a run) in the prose or a passed display name must occur whole, or as "Surname, First", inside one `names` entry or one From display name of the answered thread (a genitive on the last word is allowed). "Anna Karlsson" is refused when only "Anna Berg" and "Per Karlsson" are known. English contractions (I'll, it's, don't) are not names. Weekday and month words are skipped everywhere, so "Jan" and "Maj" as first names pass unchecked.

### Markdown is refused

A mail is plain text or HTML, and no mail client draws Markdown. Without `html`,
a `body` (or a forward's `note`) that holds `**bold**`, `__bold__`, `*italics*`,
a `#` heading, a `[text](https://…)` link or a Markdown table is refused with
"Not done: …" quoting the snippet, before any card. Bullets (`- ` / `* `),
`5 * 3`, `snake_case` and `[image:name]` marker lines pass. With `html` given
the same `body` goes through, as the plain-text version. What the reader types
on the card is never refused.

### Pictures and files in a mail

`inline_images` is a list of `{ name, path }` (absolute paths of png, jpeg,
gif or webp files). Each picture shows where `body` has `[image:name]` on a
line of its own; the tool refuses (no card, nothing written) when a marker
names no image, an image has no marker, or a path is relative, unreadable or
not an image. The mail then goes out as `multipart/alternative` (plain text
and HTML) inside `multipart/related` with the pictures, inside
`multipart/mixed` when there are `attachments` too. Without `html`, the HTML
is made from `body`: blank lines split paragraphs, a single line break
becomes `<br>`, `- ` / `* ` lines a list, numbered lines (`1. `) stay text with
their numbers as written, everything escaped. With `html` (which may hold the same markers), `body`
stays the plain-text alternative. Each picture part carries a Content-ID and
an equal `X-Attachment-Id`, which keeps Gmail's web editor from dropping it
when you open the draft and send it from there. The confirm card lists the
pictures and files by name and size. After every draft save and send the
extension reads the stored message back, and answers "Saved, but Gmail's copy
is broken: …" when a picture or file is missing there.

`gmail_sign_in` `{ account }` opens your browser to sign in: again for the
account in use, or a new one with `account: "new"`.

When the grant has ended, a tool answers "The Gmail grant for … ended: sign in
again in prifly's Vault → Connections." With no Google account connected it
says to connect one. The rules every session gets about these tools are in
`prompt.md`.

## Settings

- `account`: the email of the account to use; empty means the first one. The
  board shows this account only.
- `cwd`: the folder a mail's session works in; empty leaves it to the New
  session form.
- `unreadQuery`: the Gmail search behind the Unread column (default
  `is:unread in:inbox`).
- `refreshSeconds`: how often to look for new mail (default 120, at least 60).

## Checks

`bun test`, `bun run typecheck` and `bun run check` (biome: 500 lines per
file, 120 per function, cognitive complexity 15, no `any`, no `!`).

| File | What it is |
|---|---|
| `prifly-extension.json` | The manifest: the Google connection, the settings, the launcher and `prompt.md` |
| `index.ts` | `activate(api)` registers the tools and starts the status line and the board; the other exports answer the launcher and the menus |
| `mail-world.ts` | The mail in hand: reads it, and draws the button's glow and the chips |
| `mail-face.ts` | A thread as a card or chip shows it, read without its body |
| `mail-state.ts` | The links between sessions and mail, and when the board was last opened |
| `board.ts` | The two columns, and the rows that sign in or try again |
| `launcher.ts` | Opens a mail, starts a session from it and links the two |
| `mail-item.ts` | An opened thread as safe Markdown, its pictures and files |
| `mail-prompt.ts` | A session's first message |
| `mail-chip.ts`, `mail-actions.ts` | The chip, and the menu of a mail |
| `link-tool.ts` | `gmail_link` |
| `tools.ts` | Every tool, and the reads: search, thread, labels |
| `compose-tools.ts`, `compose-shared.ts` | Drafts, send, reply, forward, and what they share |
| `names.ts` | The name check: what a mail source proves, and the words and full names a mail leaves uncovered |
| `name-args.ts`, `name-words.ts` | The `names` and `not_names` arguments; the capitalised words and runs of them in a text |
| `change-tools.ts` | Labels, archive, mark read or unread, trash |
| `api-tools.ts`, `discovery.ts` | `gmail_api`, and `gmail_api_docs` over Gmail's discovery document |
| `tool-kit.ts` | Arguments, the connection, and the confirm card every write waits for |
| `status.ts` | The status line |
| `sign-in.ts` | The scopes, and `gmail_sign_in` |
| `connection.ts` | Picks the connection; the texts for no connection, an ended grant and an HTTP error |
| `gmail.ts`, `gmail-types.ts` | The REST client over `api.connections.fetch`, and tolerant parsers of its answers |
| `mime.ts` | Reads a message into text and attachments; builds the RFC 822 reply, new mail and forward, with files and inline pictures; checks a saved copy for lost parts |
| `mail-html.ts` | The `[image:name]` markers, and the HTML made from a plain body |
| `outgoing.ts` | Reads the local files and pictures a tool names, the card text that lists them, and the read-back after a save or send |
| `save.ts` | A thread as Markdown, and on disk with its attachments |
| `prompt.md` | The rules added to every session |
| `test/` | `fake-api.ts` (the template's fake `api`, with `confirm`, `status` and `state`), `fake-gmail.ts` (an in-memory mailbox that reads stored mail back through `parse-raw.ts`) and the tests |

## License and contributing

Source-available under the Functional Source License 1.1 with an Apache 2.0 future license (`LICENSE.md`): use it, change it and fix it freely, but not to offer a competing product. Each version becomes Apache 2.0 two years after its release.

Pull requests are welcome. Before one can be merged, its author signs the contributor agreement (`CLA.md`), which assigns the copyright in the contribution to The Startup Factory AB; the CLA bot asks for it on the pull request.
