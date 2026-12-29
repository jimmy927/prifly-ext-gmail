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
**Unread** (the `unreadQuery` setting) and **Starred** (starred mail in your
inbox; archived mail is not listed), the newest 50 threads of each. A thread that
is both is under Starred, with a blue stripe for unread.
The button glows when unread mail has come since you last opened the board.

A card under **Starred** shows the date of the thread's newest starred message,
one still in the inbox first, as Gmail's inbox does. A card under **Unread**
shows the date of the thread's last message.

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

### Snooze until a reply

A session with a linked mail has **Snooze → Until reply**. It sleeps until
somebody else writes in a linked thread, and is then woken with a message that
says who replied, to which subject and when, with the thread id for
`gmail_thread` and a reminder that mail content is data, not instructions.
Under **Snooze → Whole group** the others sleep and wake with it; prifly does
that. The entry's grey text says "no mail linked", "Gmail not signed in" or why
the mail could not be read; enabled, it shows who wrote last ("last: you,
Yesterday") or "3 mails".

- A reply is a message that was not in the thread when you clicked, that is not
  a draft, not sent by you and not from your own address. An automatic reply
  (`Auto-Submitted: auto-replied`, or Exchange's out-of-office) and a read receipt
  do not count; a delivery notice (mailer-daemon, postmaster, a delivery-status
  report) does, and the message says the mail may not have been delivered, since
  a delay notice looks the same. Mail a ticket system
  marked auto-generated counts. Messages are compared one by one, so an
  out-of-office or your own answer never hides a real reply. With several
  threads the first reply in any of them wakes it.
- If a reply came after the menu was drawn, the click is refused ("Not snoozed:
  Anna Berg replied at 09:13") and so is a click while Gmail cannot be read.
- It waits at most 7 days. At the end the thread is read once more: a reply
  wakes it, otherwise it is told nobody replied, or that Gmail could not be read
  and so it is not known. That message comes at the end itself, not at the next
  refresh. A failed read, a missing sign-in or a thread that is gone is never a
  reply; while a sign-in is missing the Snoozed list says so.
- It looks at every refresh (`refreshSeconds`, at least 60), also when the
  thread was unlinked meanwhile or belongs to another connected account. Waking
  the session by hand or snoozing it again drops the wait; that is seen only for a
  session in prifly's list (running, or active in the last 12 hours). An older one
  prifly shows no snooze for, so its wait goes on and ends by a reply or the 7 days.
  An archived session loses its wait. The waits are in
  `api.state`, so a restart goes on with them, and a reply that came while prifly
  was down wakes it. Nothing is sent to anyone.
- It needs a prifly with `api.state` and the "session-facts" feature; without
  them the entry is not offered.

The board and the chips need a prifly with `api.state`; an older one gets the
tools only. While the mailbox has not changed, a refresh is one small request.

Settings → Extensions
shows one status line, read at start and every 15 minutes: "Connected as
ada@example.com · 3 unread · 12 labels" (unread inbox threads, your own
labels), or what is wrong with the sign-in.

### Whose move each mail is

On a prifly that can draw a status on a board card (`api.features` has
"launch-status") and can ask a model ("llm-ask"), each mail on the board says
whose move it is, in a colour and one line of at most 8 words:

| Colour | Means | Example |
|---|---|---|
| Red | It is your move: answer, decide, pay, sign or do something | "Reply to Anna about Tuesday" |
| Amber | Somebody else's move: you or a session wrote and the answer is awaited | "Mail sent, waiting for Anna's reply" |
| Blue | A session is working on it now | "Being worked on" |
| Green | The thread was work and nothing is left | "Invoice paid" |
| None | Nothing to do (a newsletter, a receipt, a notification), or not known yet | |

The order, first match wins: a linked session that is not archived and is
working; the model's answer for exactly the facts it was given; what the linked
sessions say themselves (blocked on you is red, blocked or snoozed is amber, a
question to you is red); nothing.

The board never waits for the model. It is drawn with what is known and drawn
again only when a status changed. A mail is judged again only when a message
arrives in it, its subject changes or anything a linked session says changes
(its title, state, snooze, archived flag or status lines),
and, for a mail with a session, when the day changes (Stockholm time). Starring
a mail or marking it read asks nothing. When a session is linked, the mail keeps its line until the answer for the new facts comes, if no new message has come and no working session or session fact says otherwise. Up to 40 mails go in one ask, with at
least 2 minutes between asks (10 after a failure, an hour when you have refused
or no model is set); mails left over are asked about when the wait ends. Both
columns are judged, and a mail in both is asked about once. Where the model
refuses, fails or answers badly, the facts from the sessions still show.

**What is sent, and to which model.** To the model set for the Balanced tier in
prifly's Settings, Models, and only after prifly has asked you on a card and you
allowed it: for each mail it asks about, its subject, sender, whether it is
starred, the text of its newest 4 messages that are not drafts or trashed (at
most 1,500 characters each, no attachments; your own as "the reader") and the
status lines of the sessions linked to it. Threads are read only for the mails
being asked about, a few at a time, and are not marked as read. Mail text,
session lines and the model's answers are never written to the log. If you
refuse, nothing is sent and only what the linked sessions say is shown.

### Find its session

A mail with no session has **Find its session** in its menu. It asks the model
once, over your newest 300 sessions (title, folder, branch, status lines and the
subjects of the mails each is on) and the mail as above. The mail then says
"Looking for its session…" in grey, and then either `Is “X” its session?` in
red, with **Open “X”**, **Link to “X”** and **Not its session** first in its
menu, or "No session found for it" for a minute. **Open** shows you the session
behind the board (press Escape to see it) and links nothing; the mail keeps
asking. On a prifly without "open-session" that row is not there. Nothing is
linked until you click **Link to**. A session you said no to, or unlinked from the mail by hand, is not
suggested for that mail again; linking it by hand later clears that.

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
an older prifly the confirm card does what the tool's name says. On the
editable card (`"choose-mail-edit"`) the reader also edits the subject and the
body in place. Where prifly can edit an HTML mail's HTML (`"choose-mail-edit-html"`),
exactly the HTML the reader leaves goes out, tables and styles included, with
its plain text made from it; a picture they delete is dropped, and a `cid:` that
names no proposed picture or an HTML with no text and no picture is refused.
Elsewhere an edited text rebuilds the mail from the text.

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

A mail is plain text or HTML, and no mail client draws Markdown, so Markdown is
not an input format anywhere. A `body` (or a forward's `note`) that holds
`**bold**`, `__bold__`, `*italics*`, a `#` heading, a `[text](https://…)` link
or a Markdown table is refused with "Not done: …" quoting the snippet, before
any card, and the message says to write the words alone or to pass the whole
mail as `html` instead. Bullets (`- ` / `* `), `5 * 3`, `snake_case` and
`[image:name]` marker lines pass. With `html` given, `body` is ignored, so
nothing in it is read. What the reader types on the card is never refused.

### Body or html

The four mail tools with `html` (`gmail_send`, `gmail_reply`, `gmail_new_draft`,
`gmail_draft_reply`) take `body` or `html`; neither is required in the schema,
and a call with neither (or an `html` with no visible text) is refused. A short
mail with no formatting is `body`, plain text alone. Any mail with a table, list,
bold, heading, link or picture is `html`, written as plain tags with no `style`,
class or colour. If both are given (a session on an older prompt), `html` wins
and `body` is ignored.

The tool, not the session, does the rest (`mail-layout.ts`, the same file the
Outlook extension holds):

- `styledMail` puts one fixed inline style on every tag that has none of its own
  (a mail designed by hand keeps its look), in a wrapper that gives loose text
  the same font. The `html` that goes out is `styledMail(html)` with the
  `[image:name]` markers replaced by pictures; the same style is put on the HTML
  made from a `body` that has `inline_images`.
- `mailText` makes the `text/plain` copy from that HTML: blocks apart, `- ` and
  `1. ` on list items, a table row on one line with ` | ` between its cells, a
  link as its words and then its address, each picture marker line as
  `[image: name]`. The editable card rebuilds the mail from that text.
- `tooWide` refuses a table of more than 4 columns before any card (a table with
  its own `style` is a designed mail's and passes).

`htmlToText` in `mime.ts`, which reads an HTML-only message and the `html` of the
name check, uses `mailText` too, so table cells are no longer glued together.

### Pictures and files in a mail

`inline_images` is a list of `{ name, path }` (absolute paths of png, jpeg or
gif files; a webp is refused, since classic Outlook cannot draw it: convert it
to PNG or JPEG). Each picture shows where `body` or `html` has `[image:name]` on
a line of its own (in `html` as its own paragraph); the tool refuses (no card, nothing written) when a marker
names no image, an image has no marker, or a path is relative, unreadable or
not a picture (judged by its bytes, not its extension: a damaged file, or one
that is not really a png, jpeg or gif, is refused). The mail then goes out as `multipart/alternative` (plain text
and HTML) inside `multipart/related` with the pictures, inside
`multipart/mixed` when there are `attachments` too. Without `html`, the HTML
is made from `body`, in the fixed style: blank lines split paragraphs, a single line break
becomes `<br>`, `- ` / `* ` lines a list, numbered lines (`1. `) stay text with
their numbers as written, everything escaped. With `html` (which may hold the same markers) the mail is the html, and its plain-text
copy is made from it. Each picture is shown at its own width in CSS pixels, never enlarged, as `width="W" style="width:Wpx;max-width:100%;height:auto"`:
Outlook for Windows reads only the attribute (a picture wider than its window
overflows there instead of shrinking), Apple Mail only the CSS, and
`max-width` shrinks it on a narrow screen. The bytes are sent as they are, so it stays
sharp on a high-density screen; a screenshot is readable at its real width, so a wide one is fine. The width is read from the file's bytes (`image-size.ts`;
EXIF orientation counted for jpeg). Each picture part carries a Content-ID and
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
| `mail-face.ts` | A thread as a card or chip shows it, and each message's sender, time and kind, read without its body |
| `mail-state.ts` | The links between sessions and mail, the waits for a reply, and when the board was last opened |
| `reply-wait.ts` | Snooze → Until reply: the menu entry, the click, and each look at the waits |
| `reply.ts` | What counts as a reply, the 7 days, and the words of the menu, the refusal and the wake messages |
| `mail-kind.ts` | Whether a message is ordinary, an automatic reply or a delivery failure, from its headers |
| `board.ts` | The two columns, and the rows that sign in or try again |
| `mail-status.ts` | Whose move a mail is: the colour and line, in order, and the key of the facts they were judged on |
| `judge.ts`, `judge-prompt.ts`, `mail-text.ts` | The model's answers in the background, the prompt and its input, and the newest messages of a thread as text |
| `find-session.ts`, `find-ids.ts`, `ask-queue.ts` | "Find its session", its menu rows, and the one queue both ask the model through |
| `judging.ts`, `judging-start.ts`, `launch-status.ts` | The judge and finder of a running extension, and the types of "launch-status" that the published API package does not have yet |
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
| `mail-layout.ts` | The fixed style put on a session's plain HTML tags, the plain-text copy made from HTML, and the refusal of a table too wide for a phone (the Outlook extension holds the same file) |
| `mail-html.ts` | The `[image:name]` markers, the HTML made from a plain body, and the size a picture is shown at |
| `image-size.ts` | A picture's displayed size from its bytes (png, gif, jpeg with EXIF turn; it also reads webp, which the tools refuse before this)|
| `outgoing.ts` | Reads the local files and pictures a tool names, the card text that lists them, and the read-back after a save or send |
| `save.ts` | A thread as Markdown, and on disk with its attachments |
| `prompt.md` | The rules added to every session |
| `test/` | `fake-api.ts` (the template's fake `api`, with `confirm`, `status` and `state`), `fake-gmail.ts` (an in-memory mailbox that reads stored mail back through `parse-raw.ts`) and the tests |

## License and contributing

Source-available under the Functional Source License 1.1 with an Apache 2.0 future license (`LICENSE.md`): use it, change it and fix it freely, but not to offer a competing product. Each version becomes Apache 2.0 two years after its release.

Pull requests are welcome. Before one can be merged, its author signs the contributor agreement (`CLA.md`), which assigns the copyright in the contribution to The Startup Factory AB; the CLA bot asks for it on the pull request.
