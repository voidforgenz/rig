# How Rig is built

Rig is one Bun process per window. It starts Claude Code through `claude-agent-acp`, listens to the messages that come back, and draws them.

## One direction for data

![Claude Code's messages go into the event log, become state and are drawn on the screen. What you type goes through the session back to Claude Code.](images/data-flow.svg)

1. `src/acp/` turns each protocol message into a `RigEvent` (`src/state/events.ts`). Nothing past this folder knows the protocol. Only `src/acp/claude-meta.ts` reads the adapter's own `_meta` fields.
2. Each tab has an `EventLog`. Everything that happens in the tab is appended to it, including what Rig does itself.
3. Reducers in `src/state/` and `src/detectors/` are pure functions, `(state, event) => state`. `src/ui/session-view.ts` runs them and gives the results to the interface as Solid signals.
4. The interface never calls the adapter. It calls `RigActions` (`src/ui/actions.ts`), which `src/app/` implements.

So most features are an event, a reducer and something that draws the result, and the first two are tested without a screen.

## Folders

These are the folders in `src/`. A folder may import only the ones listed for it. `test/unit/imports.test.ts` holds the table and fails on anything else, types included. It also fails if two files import each other in a loop.

| Folder | What it does | May import |
| --- | --- | --- |
| `src/platform/` | paths, processes, images: what differs between systems | nothing |
| `src/text/` | cleaning and formatting text | nothing |
| `src/runner/` | downloads and runs the local model server | nothing |
| `src/update/` | finds, checks and installs newer versions | `platform` |
| `src/git/` | branch, status and identity | `platform` |
| `src/bundle/` | the skills shipped with Rig | `platform` |
| `src/privacy/` | redacted mode's masking rules | `platform` |
| `src/state/` | events, the event log, and reducers | `bundle`, `git`, `privacy` |
| `src/attach/` | images from files and the clipboard | `platform`, `state` |
| `src/acp/` | the adapter process and the protocol | `platform`, `state` |
| `src/detectors/` | risk flags and session health | `platform`, `runner`, `state`, `text` |
| `src/persist/` | files in `~/.rig` and a project's `.rig/` | `detectors`, `platform`, `privacy`, `runner`, `state`, `update` |
| `src/observer/` | asks the local model what a session is doing | `detectors`, `platform`, `runner`, `state`, `text` |
| `src/housekeeping/` | proposes memories from finished sessions | `persist`, `platform`, `privacy`, `text` |
| `src/session/` | drives one session: prompts, answers, restarts | `acp`, `attach`, `persist`, `runner`, `state` |
| `src/ui/` | everything on screen | `attach`, `bundle`, `detectors`, `git`, `persist`, `platform`, `privacy`, `runner`, `state`, `text`, `update` |
| `src/app/` | start-up and tabs: puts the rest together | any |

If a change needs a new entry in the table, say why in the pull request. Moving a shared type to a lower folder is often the better fix.

## The interface

`src/ui/app.tsx` creates the models and lays out the screen. The parts are lists or tables with one file per entry:

| Part | Where the entries are listed | One entry |
| --- | --- | --- |
| Commands | `COMMANDS` in `src/ui/commands.ts` | a name, a description and `run` |
| Shortcuts | `SHORTCUTS` in `src/ui/keys.ts`; the first match wins | `on`, `when` and `run` |
| Windows | opened with `shell.docked.open(...)` | a `RigWindow` from a file in `src/ui/windows/` |
| Panel sections | `SECTIONS` in `src/ui/panel/sections/index.ts` | a `PanelSection` |
| Transcript rows | `ROWS` in `src/ui/transcript/rows/index.ts` | a component for one kind of item |

- **`Shell`** (`src/ui/shell.ts`) is what commands and windows get: the actions, the active session, the docked window and a few more. They never touch `App()`.
- **`src/ui/model/`** has the interface's own state, one concern per file: focus, layout, the prompt, the panel's cursor. A model takes only what it needs, never `Shell`.
- **`src/ui/theme/`** has every colour and space. Components read them with `useTheme()`.

[Adding to Rig](extending.md) has a recipe for each.

## Start-up

`src/main.ts` finds Claude Code, then starts a second copy of itself. The first process only supervises, so `/reload` can restart the second one with the same tabs. `src/app/boot.tsx` starts everything in order: config, project files, the local model server, tabs, then the screen. `src/app/tabs/` has the tab manager, with one file for each job a tab has.

![A supervisor starts Rig, which starts one claude-agent-acp for each tab. On /reload Rig ends and is started again with the same tabs.](images/reload.svg)

A built Rig also serves as the adapter: with `RIG_ADAPTER=1` the same file runs `claude-agent-acp` and nothing else.

## Updates

Only a built Rig updates itself. Each half has its own file in `src/update/`:

- **The running Rig** (`updater.ts`) fetches the newest release's `update.json` and its signature at start and once a day. A newer version is downloaded, checked and left in `~/.rig/updates/<version>/`.
- **The supervisor** (`installer.ts`) puts it in the app's place before it next starts Rig, when no other Rig is open. Each open Rig has a file in `~/.rig/running/`, because `/reload` and the adapters start the app's file again, and must get the same version.

A new version is on trial until it has drawn its first frame. If it ends with an error before that, the supervisor puts the old one back, starts it, and never tries that version again.

The list is signed with ed25519, and the public key is in `src/update/key.ts`. It names the sha256 of each archive and of the app inside. The app's hash is checked again on the copy that is about to run.

After an update the supervisor is still the old version until the user quits. So these must keep working from one version to the next: exit code 75, the reload file, `RIG_SUPERVISED`, `RIG_RESTORE_RUN`, `RIG_UPDATE_NOTE` and `~/.rig/updates/state.json`.

`bun run smoke:update` shows all of this with real apps, a throwaway key and a local server.

## Privacy rules

- Redacted mode changes the screen only. A component shows text from a session, a path or a name through `useDisplay()` (`src/ui/redact-context.ts`). `test/unit/ui/redact-leak.test.tsx` looks for text that skipped it.
- A project's `.rig/config.toml` is ignored until the user trusts its exact text (`src/persist/trust.ts`).
- Housekeeping (`src/housekeeping/`) is the only part that sends session text anywhere by itself. It is off until the user turns it on, `src/housekeeping/secrets.ts` runs before anything is sent or saved, and only `src/housekeeping/memory.ts` writes to Claude's memory folder, on an accept.
- The local server's key goes to the child process's environment, never to the screen or a log.
