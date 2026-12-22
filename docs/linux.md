# Rig on Linux

The Linux apps are early. Rig is developed on a Mac, so expect rough edges and please report them.

## Install

You need:

- Linux x64 or ARM (`arm64`) with glibc, as in Debian, Ubuntu, Fedora and Arch. Alpine has no build.
- Claude Code 2.1.328 or newer, installed and signed in, with `claude` on `PATH`.
- git on `PATH`, for the git status line.

This is for x64. On ARM, use `arm64` in place of `x64`.

```bash
curl -LO https://github.com/voidforgenz/rig/releases/latest/download/rig-linux-x64.tar.gz
tar -xzf rig-linux-x64.tar.gz
mkdir -p ~/.local/bin
mv rig-linux-x64/rig ~/.local/bin/
```

Go to your project folder and run `rig`. If it isn't found, add `~/.local/bin` to your `PATH`.

## Optional tools

Rig uses these when they are installed. Without one, only that feature is missing.

| For | Install |
| --- | --- |
| opening links | `xdg-utils` |
| pasting an image with Ctrl+V | `wl-clipboard` on Wayland, `xclip` on X11 |
| sending images too large for Claude | ImageMagick |

## Known limits

- Local tabs and the observer are Mac-only.
