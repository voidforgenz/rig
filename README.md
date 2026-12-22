# Rig

A terminal UI that runs Claude Code. Your skills, hooks, rules, `CLAUDE.md`, MCP servers and plugins load as usual. Rig adds:

- **Tabs:** several sessions side by side, and resume for past runs.
- **A side panel:** subagents, tasks, context use, risk flags, assumptions and session health.
- **Redacted mode:** masks names, paths and secrets on screen for screenshots and recordings.
- **Housekeeping (off by default):** suggests what Claude should remember from finished sessions. You accept or reject each one.
- **Local tabs (Mac):** sessions on a model that Rig serves on your own machine.

## Status

Rig is developed and tested on Apple Silicon Macs. The Windows and Linux apps are early: see the known limits for [Windows](docs/windows.md#known-limits) and [Linux](docs/linux.md#known-limits).

## Download

You need Claude Code 2.1.328 or newer, installed and signed in.

| System | App | With licences |
| --- | --- | --- |
| Mac (Apple Silicon) | [rig-macos-arm64](https://github.com/voidforgenz/rig/releases/latest/download/rig-macos-arm64) | [rig-macos-arm64.zip](https://github.com/voidforgenz/rig/releases/latest/download/rig-macos-arm64.zip) |
| Linux x64 | [rig-linux-x64](https://github.com/voidforgenz/rig/releases/latest/download/rig-linux-x64) | [rig-linux-x64.tar.gz](https://github.com/voidforgenz/rig/releases/latest/download/rig-linux-x64.tar.gz) |
| Linux ARM | [rig-linux-arm64](https://github.com/voidforgenz/rig/releases/latest/download/rig-linux-arm64) | [rig-linux-arm64.tar.gz](https://github.com/voidforgenz/rig/releases/latest/download/rig-linux-arm64.tar.gz) |
| Windows x64 | [rig-windows-x64.exe](https://github.com/voidforgenz/rig/releases/latest/download/rig-windows-x64.exe) | [rig-windows-x64.zip](https://github.com/voidforgenz/rig/releases/latest/download/rig-windows-x64.zip) |
| Windows ARM | [rig-windows-arm64.exe](https://github.com/voidforgenz/rig/releases/latest/download/rig-windows-arm64.exe) | [rig-windows-arm64.zip](https://github.com/voidforgenz/rig/releases/latest/download/rig-windows-arm64.zip) |

Windows also has installers, for x64 and ARM, on the [releases page](https://github.com/voidforgenz/rig/releases/latest) with every version and its checksums.

On a Mac or Linux, unpack the archive and put `rig` on your `PATH`. This is for a Mac:

```bash
curl -LO https://github.com/voidforgenz/rig/releases/latest/download/rig-macos-arm64.zip
unzip rig-macos-arm64.zip
mkdir -p ~/.local/bin
mv rig-macos-arm64/rig ~/.local/bin/
```

Then run `rig` from any project folder. If it isn't found, add `~/.local/bin` to your `PATH`.

The Mac app is signed by Voidforge Limited and checked by Apple. The Windows apps are not signed, so [Windows warns about them](docs/windows.md#install). To check a download, put `SHA256SUMS` from the same release beside it and run `shasum -a 256 -c SHA256SUMS --ignore-missing`.

Rig then [keeps itself up to date](docs/guide.md#updates), from signed releases.

## Install from source

You need [Bun](https://bun.sh) 1.4.4 and Claude Code.

```bash
git clone https://github.com/voidforgenz/rig.git
cd rig
bun install
bun link      # puts `rig` in Bun's bin directory
```

Then run `rig` from any project folder. If it isn't found, add `~/.bun/bin` to your `PATH`.

On a Mac, the first start downloads a pinned `llama-server` and a local model of about 2.5 GB for the observer.

## Rig and your Claude account

Claude Code is not included. Rig starts the Claude Code you installed, unchanged, with the sign-in you gave it. Rig has no login of its own, and never asks for, reads or stores your Claude credentials.

## Try it without Claude Code

```bash
bun run demo
```

This plays scripted scenes in a temporary folder. It needs no account and downloads nothing.

## Documentation

- [User guide](docs/guide.md): keys, commands, tmux setup, config and local tabs.
- Rig on [Windows](docs/windows.md) and [Linux](docs/linux.md): installing it, and known limits.
- [Building and releasing](docs/building.md): binaries, signing, the installer and versions.
- [Contributing](CONTRIBUTING.md): set up, and what a pull request needs.
- [How Rig is built](docs/architecture.md) and [adding to Rig](docs/extending.md): for developers.
- [Security](SECURITY.md)

## Licence

[Apache 2.0](LICENSE). Copyright 2026 Voidforge Limited.

Rig includes Bun and packages with their own licences. The archives and the Windows installers carry them, in `licenses`. One of them, Anthropic's Claude Agent SDK, is proprietary and covered by [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance). Rig is not made or endorsed by Anthropic.
