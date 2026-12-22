# Contributing to Rig

Bug reports, fixes and features are welcome. For anything larger than a small fix, open an issue first so we can agree on the approach before you build it.

## Set up

You need [Bun](https://bun.sh) 1.4.4.

```bash
bun install
bun run demo    # Rig on a scripted agent: no Claude account, no download, no cost
bun run dev     # Rig on your own Claude Code (Mac; Claude Code installed and signed in)
```

Rig is developed and tested on Apple Silicon Macs. The unit tests also pass on Linux.

## Find your way

- [How Rig is built](docs/architecture.md): how data flows, and what each folder does.
- [Adding to Rig](docs/extending.md): recipes for a command, window, shortcut, panel section, risk rule, event or config key.
- [AGENTS.md](AGENTS.md): the short version of the rules, for people and coding agents.

## Before you open a pull request

```bash
bun run check   # types, lint and unit tests
```

The same checks run on every pull request. If you changed what is on screen, also run `bun run test:e2e` (needs tmux) and add a screenshot.

- Add a test for each behaviour you add or fix.
- Keep the change to one topic, and leave unrelated code as it is.
- Pin new dependencies to an exact version, and say in the pull request why they are needed.
- Changes to redaction, trust, updates or signing need a maintainer's review. Open an issue first.
- Keep names, home paths, keys and recorded sessions of real work out of the repo.

## Commit messages

Versions come from [Conventional Commits](https://www.conventionalcommits.org):

| Commit | Release |
| --- | --- |
| `fix:` or `perf:` | patch |
| `feat:` | minor |
| `!` after the type, or a `BREAKING CHANGE:` footer | major |
| `docs:`, `test:`, `chore:`, `refactor:` | none |

Don't change the version in `package.json` or edit `CHANGELOG.md`. A maintainer's `bun run release` does both.

## Licence

Contributions are accepted under the [Apache 2.0 licence](LICENSE), as its section 5 describes.
