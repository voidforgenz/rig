# Security

Please don't report security problems in a public issue. Use **Security > Report a vulnerability** on this repository instead, which only the maintainers can see.

Include what you did, what happened, and the version shown at the top of Rig. Remove keys, names and paths from any log you attach.

Fixes go into the latest release only.

## What Rig touches

- Rig starts Claude Code on your machine. What Claude may run is decided by Claude Code's permission modes. Rig's risk flags inform you and block nothing.
- Redacted mode changes the screen only. Logs, and what Claude sees, stay as they are.
- Housekeeping is off until you turn it on. It then sends text from finished sessions to Claude, with the secrets it recognises removed. The [guide](docs/guide.md#housekeeping) says exactly what.
- A downloaded Rig updates itself from this repository's releases. It installs only what is signed with Rig's own update key, which is not on GitHub, and only versions newer than its own. The [guide](docs/guide.md#updates) says how to turn that off. The signature doesn't cover your first download: check that against `SHA256SUMS`.
- Session records stay in `~/.rig` on your machine.
