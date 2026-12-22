# Rig on Windows

The Windows build is early. Rig is developed and tested on a Mac, so expect rough edges and please report them.

## Install

You need:

- Windows x64 or ARM, with Windows Terminal.
- Claude Code 2.1.328 or newer, installed and signed in, with `claude.exe` on `PATH`.
- git on `PATH`, for the git status line.

1. Download the `rig-setup-...` file for your system, `x64` or `arm64`, from the [latest release](https://github.com/voidforgenz/rig/releases/latest), and run it. It needs no admin rights.
2. Open a new terminal, so it picks up the new `PATH`.
3. Go to your project folder and run `rig`.

The installers and the apps are not signed yet, so SmartScreen may stop them. To go on, choose "More info", then "Run anyway". Check the file against `SHA256SUMS` first: `Get-FileHash <file>` prints its hash.

The installer puts `rig.exe` in `%LOCALAPPDATA%\Programs\Rig` and adds that folder to your user `PATH`. Rig then [updates itself](guide.md#updates). You can also run a newer installer; it stops, and changes nothing, while Rig is running. Uninstall from Windows Settings > Apps. Your `.rig` folder stays.

## Known limits

- Local tabs and the observer are Mac-only. A saved run with a local tab can't reopen that tab.
- PowerShell and `cmd` commands such as `Remove-Item -Recurse -Force` raise no risk flag. `rm` does.
- If the adapter crashes, a Claude Code process it started can stay running.
- A saved run can stay missing from `/resume` when another program has reused its process number.
- In redacted mode, text with backslashes that isn't a path can be partly masked.
- After Rig has updated itself, Settings > Apps still shows the version the installer put there.
- The tests need a Mac.
