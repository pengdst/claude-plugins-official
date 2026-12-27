# Telegram

Connect a Telegram bot to your Claude Code with an MCP server.

The MCP server logs into Telegram as a bot and provides tools to Claude to reply, react, or edit messages. When you message the bot, the server forwards the message to your Claude Code session.

## Prerequisites

- [Bun](https://bun.sh) — the MCP server runs on Bun. Install with `curl -fsSL https://bun.sh/install | bash`.

## Quick Setup
> Default pairing flow for a single-user DM bot. See [ACCESS.md](./ACCESS.md) for groups and multi-user setups.

**1. Create a bot with BotFather.**

Open a chat with [@BotFather](https://t.me/BotFather) on Telegram and send `/newbot`. BotFather asks for two things:

- **Name** — the display name shown in chat headers (anything, can contain spaces)
- **Username** — a unique handle ending in `bot` (e.g. `my_assistant_bot`). This becomes your bot's link: `t.me/my_assistant_bot`.

BotFather replies with a token that looks like `123456789:AAHfiqksKZ8...` — that's the whole token, copy it including the leading number and colon.

**2. Install the plugin.**

These are Claude Code commands — run `claude` to start a session first.

The plugin installs from a local marketplace: a folder with `.claude-plugin/marketplace.json` that points at a copy
of this plugin's folder, here `plugins/telegram`:

```json
{
  "name": "my-plugins",
  "owner": { "name": "me" },
  "plugins": [{ "name": "telegram-gateway", "source": "./plugins/telegram" }]
}
```

Install the plugin from it:
```
/plugin marketplace add /path/to/that/folder
/plugin install telegram-gateway@my-plugins
```

**3. Give the server the token.**

```
/telegram-gateway:configure 123456789:AAHfiqksKZ8...
```

Writes `TELEGRAM_BOT_TOKEN=...` to `~/.claude/channels/telegram/.env`. You can also write that file by hand, or set the variable in your shell environment — shell takes precedence.

> To run multiple bots on one machine (different tokens, separate allowlists), point `TELEGRAM_STATE_DIR` at a different directory per instance.

**4. Relaunch with the channel flag.**

The server won't connect without this — exit your session and start a new one:

```sh
claude --channels plugin:telegram-gateway@my-plugins
```

**5. Pair.**

With Claude Code running from the previous step, DM your bot on Telegram — it replies with a 6-character pairing code. If the bot doesn't respond, make sure your session is running with `--channels`. In your Claude Code session:

```
/telegram-gateway:access pair <code>
```

Your next DM reaches the assistant.

> Unlike Discord, there's no server invite step — Telegram bots accept DMs immediately. Pairing handles the user-ID lookup so you never touch numeric IDs.

**6. Lock it down.**

Pairing is for capturing IDs. Once you're in, switch to `allowlist` so strangers don't get pairing-code replies. Ask Claude to do it, or `/telegram-gateway:access policy allowlist` directly.

## Access control

See **[ACCESS.md](./ACCESS.md)** for DM policies, groups, mention detection, delivery config, skill commands, and the `access.json` schema.

Quick reference: IDs are **numeric user IDs** (get yours from [@userinfobot](https://t.me/userinfobot)). Default policy is `pairing`. `ackReaction` only accepts Telegram's fixed emoji whitelist.

## Tools exposed to the assistant

| Tool | Purpose |
| --- | --- |
| `reply` | Send to a chat. Takes `chat_id` + `text`, optionally `reply_to` (message ID) for native threading and `files` (absolute paths) for attachments. Files are sent natively by extension: images (`.jpg`/`.png`/`.gif`/`.webp`) as photos, `.ogg`/`.oga`/`.opus` as voice notes, `.mp3`/`.m4a` as audio, `.mp4` as video, anything else as a document. Max 50MB each. `as_voice: true` speaks `text` with offline text-to-speech and sends it as a voice note instead of a text message. Auto-chunks text; files send as separate messages after the text. Returns the sent message ID(s). |
| `send_media` | Send a round video note (`kind: "video_note"`, `source`: any video path; cropped square and cut to 60s) or a sticker (`kind: "sticker"`, `source`: a sticker `file_id`, a `.webp`/`.tgs`/`.webm` sticker file, or any image, which is converted to a 512px sticker). |
| `send_location` | Send a map pin from `latitude`/`longitude`. With `title` and `address` it is sent as a venue. |
| `react` | Add an emoji reaction to a message by ID. **Only Telegram's fixed whitelist** is accepted (👍 👎 ❤ 🔥 👀 etc). Pass `big: true` for the big reaction animation (default false). |
| `edit_message` | Edit a message the bot previously sent. Useful for "working…" → result progress updates. Only works on the bot's own messages. |

Inbound messages start a typing indicator that is resent every 4 seconds until
the reply is sent (capped at 10 minutes after the last inbound message). While
`reply` and `send_media` upload, it switches to the matching action: recording voice while text-to-speech renders, then sending voice, photo, video, video note or file; choosing a sticker; finding a location.

## Photos

Inbound photos are downloaded to `~/.claude/channels/telegram/inbox/` and the
local path is included in the `<channel>` notification so the assistant can
`Read` it. Telegram compresses photos — if you need the original file, send it
as a document instead (long-press → Send as File).

## No history or search

Telegram's Bot API exposes **neither** message history nor search. The bot
only sees messages as they arrive — no `fetch_messages` tool exists. If the
assistant needs earlier context, it will ask you to paste or summarize.

This also means there's no `download_attachment` tool for historical messages
— photos are downloaded eagerly on arrival since there's no way to fetch them
later.

## Fork additions

This fork keeps every upstream feature and adds the following.

**Context**
- Reply chains: quoted parent messages (up to 3 levels) reach Claude as `reply_chain` meta.
- Forwarded messages carry the original sender as `forward_origin`.
- Shared map pins arrive as `(location: lat, lon)`, venues as `(venue: title, address at lat, lon)`, with `latitude`/`longitude` (and `venue_title`/`venue_address`) in meta.
- Messages sent in quick succession are batched (5s debounce); batches of 20 or more are condensed to excerpts.

**Media**
- Documents (PDF, DOCX, CSV, TXT, JSON, up to 10MB) are downloaded automatically and passed as `document_path`. Audio, video, video notes and stickers arrive as attachments with `attachment_file_id`.
- Outbound voice, audio, video, video notes, stickers and locations are sent as native Telegram messages. Text-to-speech, video-note and sticker conversion run offline with macOS `say` and `ffmpeg` (with libopus, libx264 and libwebp), which must be on `PATH`.
- Photo albums arrive as one notification with every path in `image_path`.
- Downloads are cached per file, so the same file is never fetched twice.
- Voice messages are transcribed with Whisper when `OPENAI_API_KEY` is set (in the shell or in `~/.claude/channels/telegram/.env`). Without it, voice arrives as an audio attachment. The spoken language defaults to Indonesian (`id`); set `voiceLanguage` in `access.json` to change it.

**Interaction**
- `reply` and `edit_message` accept `format: "rich"`: plain markdown is sent as a native Telegram rich message (`sendRichMessage`, Bot API 10.5; `edit_message` uses `editMessageText` with `rich_message`). Prefer it for tables. Supported markdown: pipe tables with a header row and `:---` / `:---:` / `---:` alignment (more than 20 columns becomes a code block), `#` to `######` headings, `-`/`*`/`1.` lists with one nesting level (2+ spaces) and `- [ ]`/`- [x]` task items, fenced code with a language, `---` dividers, `>` quotes, `<details><summary>Title</summary>` ... `</details>` collapsibles, and inline `**bold**`, `*italic*`/`_italic_`, `~~strike~~`, `` `code` ``, `||spoiler||` and `[text](url)` (only http, https and tg links; others stay plain text). Backslash escapes a character. Replies are split between top-level blocks so a table, code fence or details block is never cut; a message over 500 blocks or 32768 characters ends with `… (truncated)`. If Telegram rejects a rich message (for example a Bot API older than 10.5), the chunk is resent as MarkdownV2 with tables and code in monospace blocks, and if that fails as plain text; the failure is logged to stderr with its error code and description only. Attachments, `reply_to`, `buttons` and `keyboard` behave as with the other formats.
- `reply` accepts `buttons` (inline) and `keyboard` (reply keyboard). A button press arrives as `(button: <label>)`; a keyboard tap arrives as a normal message. The next plain reply to that chat removes the reply keyboard.
- Status reactions update in place: read, then ✍ (sent with the big animation) while Claude works, cleared on reply. Updates for one message are applied in order. Reactions are validated against Telegram's whitelist before the API call.
- The typing indicator is kept alive until the reply is sent (resent every 4s, capped at 10 minutes after the last inbound message) and switches to an upload action while attachments are sent.

**Phone control (Claude Code 2.1.81 or newer)**
- Permission prompts from every live Claude Code session are relayed to your DMs, tagged with the session name (see "All-session permission prompts" below).
- `AskUserQuestion` prompts are sent to your DMs with option buttons (toggle buttons plus Done for multi-select). Your answer is handed back to Claude Code by the shipped `PermissionRequest` hook. Prompts from sessions where the server is not running fall through to the terminal.
- On older Claude Code versions both are disabled with a warning on stderr; everything else keeps working.

**All-session permission prompts**

Channel messages only reach the session that runs the plugin, so permission prompts are relayed by a user-level `PermissionRequest` hook (`hooks/permission.ts`) that fires in every session on the machine. It is not part of the plugin's own `hooks.json`, because that would only load where the plugin is enabled. Add it to `~/.claude/settings.json`, merged into the existing `hooks` object (use the absolute path of your checkout and your state directory):

```json
"PermissionRequest": [
  {
    "matcher": "",
    "hooks": [
      {
        "type": "command",
        "command": "TELEGRAM_STATE_DIR=/path/to/state bun /path/to/external_plugins/telegram/hooks/permission.ts",
        "timeout": 3600
      }
    ]
  }
]
```

- Each prompt arrives as one message, `🔐 <session name>` then the tool and a short preview. The buttons are Allow and Deny plus one button per "remember" option that prompt actually carries (always allow a directory, don't ask again for a rule, switch to a mode). A prompt with no such options gets only Allow and Deny. See more shows the details.
- The message is deleted as soon as the prompt is resolved, whether you tapped a button, answered in the terminal, or it was resolved any other way.
- The terminal prompt stays answerable while Telegram waits. The hook does nothing, and the normal prompt appears, when the server is not running or no chat is allowlisted.
- Previews hide secrets before anything is written to disk or sent: tokens and API keys, secret-looking environment values and flags, private keys, URL credentials, emails, phone numbers and long opaque strings. File contents are never shown, and a URL loses its query string. Tools without a dedicated preview show argument names and sizes only; values appear under See more, redacted.
- Limits: button labels are built from the hook's `permission_suggestions` data, because Claude Code does not pass the dialog's own option text to hooks. That list can include choices the terminal reaches by shortcut (for example a mode switch on Shift+Tab) and not as a numbered option. Feedback text ("Tab to amend") and Esc to cancel have no Telegram equivalent. `AskUserQuestion` from sessions without the plugin is not relayed.

**Monitoring**
- Agentic mode: while Claude works, one "Working… (Ns)" message lists the latest tool calls and is edited in place (at most every 1.5s). It is deleted when Claude replies, so the reply still pings your phone, or when the turn ends without a reply.
- Rich pinned status: each allowlisted DM gets one pinned message. Its first line, which is what Telegram's collapsed pin bar shows, reads `📌 ctx 42% · 5h 17% · 7d 40%`. The following lines show context tokens against the model's window, the plan-limit reset times, and the session (working directory), model and Claude Code version. It is edited in place whenever new usage numbers arrive, at most every 30s.
- Poller log: everything the server writes to stderr is also appended, with a timestamp, to `server.log` in the state directory (mode 600, rotated to `server.log.1` at 1 MB). A `getUpdates` request that takes longer than 45s is aborted and polling retries; uploads and downloads keep the client default. If a `getUpdates` request has not returned for 60s, the log gets `getUpdates has not returned for Ns`, and `getUpdates returned after Ns` when it does.
- Inbound log: `inbound.jsonl` in the state directory (mode 600, rotated to `inbound.jsonl.1` at 1 MB) gets one JSON line per inbound message once its notification has been sent to Claude Code, without the message text: `{"message_id":13893,"chat_id":"123456789","sent_at":"2026-11-18T14:22:59.000Z","received_at":"2026-11-18T14:26:49.500Z","notified_at":"2026-11-18T14:27:01.030Z"}`. `sent_at` is the Telegram date (for a button press, the time of the press), `received_at` is when the poller started handling the update, `notified_at` is when the notification was written. Messages that arrive together share one `notified_at`.
- `/usage` in a DM shows the same context and plan-limit numbers on demand.
- Both read `session.json` in the state directory, written by the shipped mod `hooks/measure.ts` from the mods API (`$.session.usage()`). On Claude Code 2.1.326 the mod runs without `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS` set. `session.json` is one file per state directory, so when several sessions share it, it shows the session that measured last.

**Tuning**

The behaviour above is tuned in `access.json`, next to `ackReaction`. Every key is optional; leaving it out keeps the default. Edits apply to the next message without a restart (except in static mode). Set them by hand or with `/telegram-gateway:access set <key> <value>`.

| Key | Default | Effect |
| --- | --- | --- |
| `ackReaction` | `"👀"` | Reaction on receipt. `""` turns the stage off. |
| `ackReactionBig` | `false` | Send the receipt reaction with the big animation. |
| `workingReaction` | `"✍"` | Reaction while Claude works. `""` turns the stage off. |
| `workingReactionBig` | `true` | Send the working reaction with the big animation. |
| `doneReaction` | `""` | Reaction once Claude replies. `""` clears the reaction. |
| `doneReactionBig` | `false` | Send the done reaction with the big animation. |
| `typingKeepAlive` | `true` | Keep the typing indicator alive until the reply. `false` sends it once. |
| `typingIntervalSeconds` | `4` | How often the typing indicator is resent. |
| `typingMaxSeconds` | `600` | Stop resending this long after the last inbound message. |
| `deliveredMessageCommand` | unset | Command and arguments, as a list, run once for each delivered message whose sender is in `allowFrom`, for example `["record-message", "--id", "{message_id}"]`. `{message_id}` is replaced by the message's id; no message text, chat id or user name is passed. It runs without a shell, detached, and is never waited for; a command that is missing or exits non-zero writes one stderr line and delivery goes on. Unset or `[]`: nothing runs. |
| `pinnedStatus` | `true` | Maintain the pinned status message. |
| `pinnedIntervalSeconds` | `30` | Minimum time between pinned status edits. |
| `progressMessage` | `true` | Show the "Working…" progress message. |
| `voiceLanguage` | `"id"` | ISO-639-1 language passed to Whisper. |
| `ttsVoice` | `"Damayanti"` | macOS `say` voice for `as_voice` (list them with `say -v '?'`). |
| `ttsRate` | unset (`say` default, about 175) | Speaking rate for `as_voice`, in words per minute. |
| `ttsPitch` | unset (no change; 44 is the voice's own pitch) | Base pitch for `as_voice` (`say`'s `[[pbas N]]`); higher is higher. `[[` in the spoken text is stripped so a message cannot inject its own `say` commands. |
| `languageDenylistFile` | none (no check) | File of `translated phrase\|English term` lines. `reply` and `edit_message` text containing a listed phrase (whole word, any case) is **sent as written**; the tool result gains a leading line `possible translated term: "<phrase>" -> "<english>"` (terms joined with `; `) so the sending session can self-correct. An empty or unset value turns the note off; an unreadable file means no note (reported once to stderr). Read on every send. |

Reaction emoji must be on Telegram's whitelist; anything else falls back to the default. Numbers must be positive; anything else falls back to the default.

Example: a quieter setup with 👍 on reply, no progress message and a slower pin:

```json
{
  "dmPolicy": "allowlist",
  "allowFrom": ["<your user id>"],
  "groups": {},
  "pending": {},
  "doneReaction": "👍",
  "workingReactionBig": false,
  "progressMessage": false,
  "pinnedIntervalSeconds": 60
}
```

Environment variables are kept for secrets (`TELEGRAM_BOT_TOKEN`, `OPENAI_API_KEY`) and fixed setup (`TELEGRAM_STATE_DIR`, `TELEGRAM_ACCESS_MODE`).

**Shipped hooks** (`hooks/hooks.json`, run with `bun`)
- `PermissionRequest` on `AskUserQuestion` runs `hooks/ask.ts`.
- `PreToolUse`, `PostToolUse` and `Stop` (async) run `hooks/progress.ts`, which appends events to `progress.jsonl` in the state directory. Telegram's own tools are skipped.
- The mod `hooks/measure.ts` (listed under `modules`) writes `session.json` on every `session.measure` event.

**Loading the fork**

```sh
claude --plugin-dir /path/to/external_plugins/telegram
```

Use `--plugin-dir` for development; install from a local marketplace for a permanent setup. Pairing and the token setup above are unchanged.
