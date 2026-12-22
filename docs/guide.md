# Rig user guide

To install Rig, see the [README](../README.md#install-from-source). It runs its own pinned `llama-server` (downloaded to `~/.rig/bin` on first start) for the observer and local tabs; models download to `~/.rig/models`.

## tmux

Add to `~/.tmux.conf`:

```tmux
set -g allow-passthrough all      # copy and "needs you" notifications, in hidden panes too
set -g extended-keys on           # Shift+Enter
set -g extended-keys-format csi-u
```

Copying also needs a terminal that allows OSC 52 clipboard writes. If tmux takes Ctrl+L or Ctrl+J, as vim-tmux-navigator does, use Alt+M and Shift+Enter instead.

## Keys

| Key | Action |
|---|---|
| Enter | Send |
| Shift+Enter, Ctrl+J | New line |
| Esc | Cancel the turn; in a window, back to the input |
| Tab | Move between the input, a docked window, the tray and attached images |
| Shift+Tab | Cycle mode: Manual, Accept edits, Plan, Auto |
| Ctrl+N | New tab, new local tab, or resume a past session |
| Alt+1-9, Alt+Left/Right | Switch tab |
| Alt+M, Ctrl+L | Model and effort |
| Ctrl+G | Handoff: draft a starter prompt for a fresh session |
| Ctrl+P | Focus the panel's flags (opens the panel when narrow) |
| Ctrl+O | Peek at a subagent; Up/Down switch, Esc closes |
| Ctrl+E | Expand or collapse tool rows; in the input, go to the end of the line |
| Ctrl+Y | Bring back a hidden "Your move" tray |
| Ctrl+V | Attach the image on the clipboard |
| Ctrl+X Ctrl+S, Ctrl+Enter | Send now: Claude reads your unread messages and the draft at once |
| Ctrl+X Ctrl+R | Redacted mode on or off |
| Up | On an empty input, edit your newest unread message |
| Backspace | On an empty input, remove the last attached image |
| r | Retry after a failure, with an empty input |
| Ctrl+C twice | Quit |

**Mouse:** click to focus, answer, pick rows and switch tabs. The wheel scrolls. Dragging over text copies it on release.

**Commands:** `/clear`, `/resume` (list past runs, one per launch: Enter restores the run, → shows its tabs and earlier sessions, f restores and offers a fresh start, Esc closes), `/handoff`, `/notes` (edit this project's notes), `/housekeeping` ([below](#housekeeping)), `/local`, `/model`, `/mode`, `/redact` (Off, Default or Strict, or the four switches: me, project, secrets, work), `/close`, `/reload` (restart Rig with the same tabs), `/update` ([below](#updates)), `/quit`. Everything else in the `/` list goes to Claude Code.

**While Claude works:** you can keep sending messages. Under each one, `✓` with the time means sent; `✓✓ read` with the time means Claude has read it, which happens at its next step.

Until Claude has read a message you can still change it, with the buttons under it. **edit** puts it back in the input. **cancel** drops it, and Claude never sees it. **send now** has Claude read every unread message and your draft at once, as one message: a reply being written stops there, and a running command moves to the background. While a permission or question is open it waits for your answer, and a `/` command always waits for the turn to end. Ctrl+Enter needs a terminal that tells it from Enter.

Claude may put a reaction (👍 👀 💡 🎉 🙏 😂) on a message you send mid-turn. Three dots lighting up in turn show Claude is still busy when no running step shows its own spinner; with motion off they stay lit. The done row comes once, after every message you sent is finished. A restored session shows no ticks for its older messages.

**Redacted mode:** bars names, paths, secrets and code as `█` on screen only, for screenshots and recordings; logs and what Claude sees are unchanged, and the input box and notes editor show raw text. It can miss some text, such as a folder name with brackets or a user name with a space, so check the screen before you share it.

**Images:** drop an image file on the input (PNG, JPEG, GIF or WebP), or press Ctrl+V with an image on the clipboard. Images over 2576 px on the long edge are shrunk to that. They show above the input as thumbnails; click one to preview it (←→ step, x remove, Esc close). Sent images show as `▣ name · size` under the prompt; click to preview. Inside tmux, images draw as coloured blocks; see `[images]` below.

After a restore, and on returning to a tab after `recap.idle_minutes` without input, a RECAP block in the transcript shows the recap sentence and any open loops.

When a tab's task list is all done, a green FRESH START window offers a drafted starter prompt: `y` starts a fresh session in the same tab, `e` edits the draft, `n` or Esc dismisses.

Rig needs a terminal of at least 80×24. Below 110 columns the panel collapses to a one-line strip.

## Local tabs

A local tab is a Claude Code session on a model served by Rig's own llama-server, with its own lighter config.

```bash
rig init-local                      # creates ~/.rig/local-claude/ (short rules, no skills)
```

Open one with `/local` or the "New local session" row in Ctrl+N. `rig init-local` never overwrites an existing directory.

Add models under `local.models` in `config.toml`; a model downloads the first time a tab uses it.

## Housekeeping

`/housekeeping` suggests things for Claude to remember next time, taken from sessions you finish in Rig. It is off until you turn it on in its window. Then you accept or reject each suggestion, and `u` takes back the last one you accepted, until you close Rig.

![Rig removes the secrets it recognises from a finished session and sends the text to Claude Haiku. You decide on its suggestions, and only those you accept go into Claude's memory.](images/housekeeping.svg)

**What it reads:** what was said in a Claude session while it was open in a Rig tab and housekeeping was on and not paused. It reads it once you close the tab, or leave the session with `/clear` or `/handoff`. It leaves out handoff texts, and never reads sessions on a local model. What you say outside Rig is left out too, unless the same session is open in Rig at that moment.

**What it sends:** what you and Claude wrote, short error lines from tools, your memory index, and the suggestions you haven't decided on or turned down. It goes to Claude Haiku through your own Claude Code, so it counts against your plan or your API key. The call has no tools and isn't saved as a session.

**Secrets:** Rig removes keys, passwords and tokens it recognises before it sends or saves anything. Where a password is mentioned it removes the rest of the sentence too. It still can't recognise every kind. Leave housekeeping off if your sessions hold text that must not be sent again.

**What it saves:** nothing until you accept. An accepted memory is a new file in the project's [Claude Code memory folder](https://code.claude.com/docs/en/memory), plus one line in its `MEMORY.md`. Rig never overwrites a memory. It doesn't work with `autoMemoryDirectory` or `CLAUDE_CODE_PROJECT_DIR_NAME` set, or with auto memory off. Rig sees these in Claude Code's settings files, but not when your company sets them some other way.

**Limits:** three suggestions a day for each project, ten waiting in all, and about $0.10 a day by Claude Code's own estimate. With ten waiting it reads nothing more. A suggestion you leave alone goes after 30 days. It works only while Rig is open and no turn is running in that window.

Its files are in `~/.rig/housekeeping/`. Turning it off keeps the suggestions and forgets the sessions it had noted.

## Updates

A downloaded Rig keeps itself up to date. It looks for a newer release on GitHub at start and once a day, downloads it quietly, and is replaced the next time you start it. The line under the input says when one is ready.

`/update` does it now: it checks, downloads, and restarts Rig with the same tabs. It asks first if a turn is running or you have a draft.

- An update waits until no other Rig is open.
- Rig installs only versions signed with Rig's own update key. On a Mac the new app must also be signed by the same developer as the one you have.
- If a new version ends with an error before its first screen, Rig puts the old one back and doesn't try that version again.
- If Rig can't replace its own file, for example in a folder you can't write to, it gives you the download link instead.
- The check asks GitHub for two small files. It sends no version, name or ID, but GitHub sees your IP address, as with any download.

To change this, set `mode` under `[updates]`: `ask` only tells you about a newer version, and `off` never looks. `/update` works in every mode. A Rig installed from source doesn't update itself.

## Config

Optional: `~/.rig/config.toml`, read once at start. These are the defaults:

```toml
[health]
same_file_edits = 4
failing_command = 3
failing_test = 3
tool_calls = 40
turn_minutes = 15

[theme]
mode = "auto"     # auto, dark, light
color = "auto"    # auto, 256, truecolor
motion = "on"     # on, off

[images]
protocol = "auto"   # auto, kitty, blocks; auto draws blocks inside tmux

[claude]
model = "opus"
# path = "/absolute/path/to/claude"   # when claude is not on PATH; this file only

[observer]
model = "unsloth/Qwen3-4B-Instruct-2507-GGUF:Q4_K_M"
open_loops = false   # list open loops in recaps

[recap]
idle_minutes = 15    # number > 0

[local]
models = ["unsloth/Qwen3.6-35B-A3B-GGUF:UD-Q4_K_M"]
first_output_seconds = 300
stall_seconds = 120
tool_seconds = 900

[housekeeping]
daily_usd = 0.10     # the most it may spend in a day; this file only

[updates]
mode = "auto"        # auto, ask, off; this file only
```

A bad value falls back to that key's default, with a notice naming the line.

| Variable | Effect |
|---|---|
| `RIG_HOME` | Use this directory instead of `~/.rig`, except for logs |
| `RIG_COLOR` | `256` or `truecolor`; overrides `[theme] color` |
| `RIG_DEBUG=1` | Write debug and adapter logs to `~/.rig/logs/`, whatever `RIG_HOME` is |
| `CLAUDE_CODE_EXECUTABLE` | The Claude Code to run; wins over `[claude] path`. Rig needs 2.1.328 or newer |

## Project folder

Rig keeps each project's notes and score in `.rig/` at the project root (the git root, or the folder Rig starts in). It writes `.rig/.gitignore` once and never overwrites it:

```
# Written by Rig. config.toml is meant to be committed; the rest is per machine.
notes.md
score.json
open-loops.md
*.tmp
```

So `.rig/config.toml` is meant to be committed, while notes, score and open loops stay on this machine.

`.rig/open-loops.md` is Rig's file. Tick a line (`- [x]`) to close a loop; Rig drops it on the next write and never adds it back. Un-ticking a line does not reopen a closed loop. Rig rewrites the whole file each time, so hand edits anywhere other than the `- [ ]` lines are erased on the next write.

Rig ignores `.rig/config.toml` until you trust it from the window it offers at start. Trust covers that file's exact text: any edit to it needs trusting again. Files the config names, such as a `chat_template` path, are not part of what was trusted, so a change to one does not ask again.
