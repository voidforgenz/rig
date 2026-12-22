# Building and releasing

Rig builds to one file per platform. Azure signing has not been tested yet.

## Build

You need Bun 1.4.4 and `bun install` done. Every file builds on a Mac; the Windows installers build on Windows.

```bash
bun run build                  # all five files
bun run build darwin-arm64     # or windows-x64, windows-arm64, linux-x64, linux-arm64
```

The files land in `dist/`, such as `rig-darwin-arm64` and `rig-windows-x64.exe`.

- Each file embeds OpenTUI's native library for its target. If that package is missing, the build runs `bun install --frozen-lockfile --os=<os> --cpu=<cpu>` first, which needs a network. `bun.lock` does not change.
- Bun is inside each file. After a Bun update, replace `packaging/licenses/bun-<version>.md` with that version's `LICENSE.md`.
- Claude Code is not bundled. Rig uses the one the user has installed.
- The binary ignores a `.env` or `bunfig.toml` in the folder it is run from.

`bun run smoke:app dist/<file>` checks that a file starts on this machine. It needs no Claude Code.

`bun run smoke:binary` checks a built Mac binary more fully. It needs a `~/.rig/sample-project` folder, and the model server and observer model that Rig downloads on its first start. Add `--no-turn` to skip the real Claude turn.

## Sign and notarize on a Mac

| Variable | Value |
| --- | --- |
| `RIG_SIGN_IDENTITY` | a codesign identity in your keychain |
| `RIG_NOTARY_PROFILE` | a notarytool keychain profile; needs the identity too |

Set up notarizing once. It asks for an app-specific password for your Apple ID. `<TEAM_ID>` is the 10 characters in the identity's name.

```bash
xcrun notarytool store-credentials rig-notary --apple-id "<APPLE_ID_EMAIL>" --team-id "<TEAM_ID>"
```

Then build, and check the result:

```bash
RIG_SIGN_IDENTITY="Developer ID Application: <NAME> (<TEAM_ID>)" RIG_NOTARY_PROFILE=rig-notary bun run build darwin-arm64
spctl --assess --type execute -vv dist/rig-darwin-arm64
```

Leave out `RIG_NOTARY_PROFILE` to sign without notarizing.

- The binary gets the hardened runtime and the `allow-jit` entitlement (`packaging/entitlements.plist`). OpenTUI's library is signed before it is embedded.
- If signing or notarizing fails, the build exits 1 and removes the output file. A rejected notarization prints the `notarytool log` command to run.
- `notarytool` waits at most an hour.

## Build the Windows installer

On Windows, `bun run installer` builds `rig.exe` and packs it into `dist/rig-setup-<version>-x64.exe`, with a `.sha256` file beside it. `bun run installer windows-arm64` makes the ARM one. You need:

- Bun: `winget install Oven-sh.Bun --version 1.4.4`
- Inno Setup 6: `winget install JRSoftware.InnoSetup --scope user`
- To sign: the Windows SDK (signtool). For Azure, also the .NET 8 runtime or newer and the Azure CLI.

| Set | Result |
| --- | --- |
| nothing | `...-unsigned.exe` |
| `RIG_WIN_SIGN_ENDPOINT`, `RIG_WIN_SIGN_ACCOUNT`, `RIG_WIN_SIGN_PROFILE` | signed by Azure Artifact Signing |
| `RIG_WIN_SIGN_THUMBPRINT` | signed by that certificate from the Windows certificate store |
| the thumbprint and `RIG_WIN_SIGN_UNTRUSTED=1` | `...-untrusted.exe`, for trying it with a self-signed certificate |

Four files are signed: OpenTUI's DLL, `rig.exe`, the uninstaller and the installer. If signing fails, the build exits 1 and leaves no `rig.exe` or installer. `--require-signed` refuses to build anything else.

### Sign with Azure

Set up an account, a validated identity and a Public Trust certificate profile with Microsoft's [quickstart](https://learn.microsoft.com/azure/artifact-signing/quickstart). Then run `az login`, set the three `RIG_WIN_SIGN_*` variables and run `bun run installer --require-signed`.

### Build it on GitHub

Releases carry unsigned installers for now. For a signed x64 one, start the `Windows installer` workflow by hand. It uploads the installer as an artifact. Signed runs only work from `main`; untick "signed" to build from another branch.

A signed run logs in to Azure with OpenID Connect, so the app registration it uses must trust this repository's `main` branch. Set the repository variables `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` and the three `RIG_WIN_SIGN_*` names above.

## Bundled skills

Rig carries one plugin, `rig-skills`, in `bundled/rig-skills/`. Its only skill is `/do`. To change it:

1. Edit the files in `bundled/rig-skills/`.
2. List every new file in `BUNDLE_FILES` in `src/bundle/files.ts`.
3. Run `bun run test`. It fails when a file isn't listed, or holds a home path, an email address or one of your private words.

At start, a binary unpacks the plugin to `~/.rig/bundled/<hash>/` and passes that folder to each Claude tab. From source, Rig uses the repo folder. Local tabs get no bundled skills.

- If you have your own `do` skill in `~/.claude/skills/do`, Claude Code uses that one, and Rig says so at start when the two differ.
- `/do` calls skills from two other plugins. If they are missing, Rig offers once to install `planning-with-files@planning-with-files` and `marketing-skills@marketingskills`. It remembers a "no" in `~/.rig/plugin-offer.json`.

## Versions and releases

```bash
bun run release --dry-run    # prints the next version and its changelog entry
bun run release              # cuts it
```

- The version comes from the commits since the last `v*` tag: `fix` or `perf` is a patch, `feat` a minor, `!` or a `BREAKING CHANGE:` footer a major. Other types release nothing.
- With no tag yet, it releases the version already in `package.json`.
- It needs `main` with no uncommitted changes, and runs the leak check, unit tests, typecheck and lint first.
- It writes `package.json` and `CHANGELOG.md`, commits and tags. It never pushes.

To publish it:

1. `git push --follow-tags`
2. On GitHub, create a release from that tag and publish it.
3. Approve the `mac` job when the `Release` workflow asks. It signs the Mac app.
4. When the workflow is done, run `bun run update:sign`. Until then no installed Rig is offered the version.

The workflow (`.github/workflows/release.yml`) tests, builds and starts every app, then attaches them all with `update.json` and `SHA256SUMS`. The release has no files until then, and none if a job fails: fix the cause and re-run the failed jobs. Leave "immutable releases" off in the repository settings, since it blocks files added after publishing.

To rehearse, start the workflow by hand. It keeps the files on the run and touches no release.

### Sign the update

Installed Rigs update themselves only to a release whose `update.json` is signed with Rig's update key. The key is in the maintainer's Mac Keychain and never on GitHub, so nobody who gets into the repository can send out an update.

Make the key once, before the first release. A Rig built without its public half can never be updated, so `bun run release` and the workflow refuse to go on without it.

```bash
bun run update:key             # keeps the private key in your Keychain, writes src/update/key.ts
bun run update:key --backup    # copies the private key to the clipboard, for your password manager
```

Then commit `src/update/key.ts`. On a new Mac, copy the key from the password manager and run `bun run update:key --restore`.

`bun run update:sign` downloads the release of this checkout's version, or of the tag you give it. It checks every file against `SHA256SUMS`, the app inside each archive, and that Apple notarized the Mac app. It shows the hashes and asks. macOS then asks before it lets the script read the key.

- If you run the release workflow again, sign again: the new files have new hashes.
- If the key is lost, or someone else gets it, installed Rigs have to be updated by hand to a version with a new key.
- To withdraw a version, delete `update.json.sig` from its release. A Rig that has downloaded it but not installed it drops it at its next check. One that already runs it needs a higher version.

`bun run smoke:update` shows on this machine that a built Rig updates, starts, and undoes a version that doesn't start.

### Set up the Apple keys

Do this once, in a public repository. GitHub's Team plan only offers approvals there.

1. In Settings > Environments, create `release`. Add yourself as required reviewer, turn off administrator bypass, and allow only the `main` branch and `v*` tags.
2. In Keychain Access, export the "Developer ID Application" certificate with its key as a `.p12`, with a strong password.
3. In App Store Connect, create a team API key with the Developer role, for notarizing.
4. Add the environment's secrets. Pipe the files in, so no key lands in your shell history:

```bash
base64 -i cert.p12 | gh secret set MAC_CERT_P12 --env release
gh secret set MAC_CERT_PASSWORD --env release      # asks for it
gh secret set NOTARY_KEY_P8 --env release < AuthKey.p8
gh secret set NOTARY_KEY_ID --env release          # asks for it
gh secret set NOTARY_ISSUER_ID --env release       # asks for it
```

5. Delete the `.p12` and `.p8` files, or keep them in a password manager.

One step of one job reads these secrets, and `test/unit/workflows.test.ts` fails if another could. If a key leaks, revoke the certificate in your Apple developer account and the API key in App Store Connect.

`bun run leak:check` looks in every tracked file for your git name and email, your home folder, and each line of `~/.rig/private-words.txt`. Keep client and project names in that file; it stays on your machine.

## Other checks

| Command | What it does |
| --- | --- |
| `bun run bench` | performance budgets |
| `bun run smoke:runner` | the real local model server with real models; downloads them on first use |
| `bun run eval:observer` | scores the observer on `eval/`; needs a running `llama-server` |
