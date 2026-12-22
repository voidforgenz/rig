# Rig

A terminal UI (Bun, TypeScript, OpenTUI and Solid) that runs Claude Code as an ACP client over `claude-agent-acp`.

[docs/architecture.md](docs/architecture.md) explains the design. [docs/extending.md](docs/extending.md) has a recipe for each kind of addition: follow it.

## Layout

- `src/acp/`: the adapter process and protocol. Only `src/acp/claude-meta.ts` may read the adapter's `_meta` fields.
- `src/app/`: start-up, tabs, and the supervisor that `/reload` restarts under.
- `src/session/`, `src/state/`: one session's event log, and the state derived from it.
- `src/ui/`: everything drawn on screen, by area: `hud`, `panel`, `transcript`, `input`, `windows` and the shared `theme`. Its own state is in `src/ui/model/`; `src/ui/commands.ts` and `src/ui/keys.ts` list the commands and shortcuts.
- `src/privacy/`: redacted mode's masking. `src/text/`: cleaning and formatting text.
- `src/detectors/`: risk flags and session health.
- `src/observer/`, `src/runner/`: the local model that watches a session, and the server it runs on.
- `src/housekeeping/`: proposes memories from finished sessions, and saves the accepted ones.
- `src/update/`: finds, checks and installs newer versions of a built Rig.
- `src/persist/`: files in `~/.rig` and a project's `.rig/`.
- `bundled/rig-skills/`: skills shipped with Rig. List every file in `src/bundle/files.ts`.
- `scripts/`: build, release and check scripts. `packaging/`: the installer script and signing entitlements.
- `test/unit/`: the same folders as `src/`. `eval/`: the observer's eval cases.

## Rules

- Each folder may import only the folders `test/unit/imports.test.ts` lists for it, types included, and files never import each other in a loop.
- Source files stay under 600 lines (`test/unit/file-size.test.ts`).
- Text from a session, paths and names reach the screen through `useDisplay()`, so redacted mode can mask them.
- Gates: `bun run check`. Also `bun run test:e2e` when the screen changed.
- `bun run demo` shows the interface without Claude Code; use it to look at a change.
- Dependency versions are pinned exactly in `package.json`. Add one with `bun add`, then pin it.
- Versions follow semver and come from the commit types: `fix`/`perf` = patch, `feat` = minor, `!` or a `BREAKING CHANGE:` footer = major. `bun run release` bumps, tags and updates `CHANGELOG.md`; never edit the version by hand.
- Record adapter fixtures only against `~/.rig/sample-project/`, and promote them with `bun run fixture:promote`, which scrubs them.
- Changes to redaction (`src/privacy/redact.ts`, `scripts/fixture-scrub.ts`), trust (`src/persist/trust.ts`), housekeeping (`src/housekeeping/`), updates (`src/update/`, `scripts/update-*.ts`) or signing need a maintainer's review.
- No personal names, home paths, ticket numbers or client names in code, comments, tests or docs. `bun run leak:check` looks for the maintainer's own.
