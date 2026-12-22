/**
 * The two image tools Rig borrows from the OS, each on a private temp copy that is deleted either
 * way: reading an image off the clipboard (terminals paste text only) and shrinking an image
 * so its longest edge fits. darwin: `osascript` and `sips -Z`. win32: Windows PowerShell 5.1, which
 * ships with Windows, running a constant script over .NET's System.Windows.Forms and System.Drawing;
 * the paths reach it through the environment, never inside the script text. linux: `wl-paste` or
 * `xclip`, and ImageMagick, none of which is sure to be installed. A missing tool, a
 * failure or no image is undefined, and nothing is logged.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface ImageToolDeps {
  platform?: NodeJS.Platform;
  which?(cmd: string): string | null;
  /** Rig's environment, which says whether Linux runs Wayland. */
  env?: Record<string, string | undefined>;
  /**
   * Runs `cmd` to its end with `env` (the inherited one when absent), its output written to
   * `stdoutFile` when there is one; resolves with its exit code.
   */
  run?(
    cmd: string[],
    env?: Record<string, string | undefined>,
    stdoutFile?: string,
  ): Promise<number>;
}

type Which = (cmd: string) => string | null;

/** Linux's clipboard reader, which prints the image. xclip also works on Wayland, through XWayland. */
function linuxPaste(which: Which, env: Record<string, string | undefined>): string[] | undefined {
  if (env.WAYLAND_DISPLAY && which("wl-paste")) {
    return ["wl-paste", "--no-newline", "--type", "image/png"];
  }
  return which("xclip") ? ["xclip", "-selection", "clipboard", "-t", "image/png", "-o"] : undefined;
}

/** ImageMagick 7 is `magick`; version 6, still what many distributions ship, is `convert`. */
const linuxShrink = (which: Which) => ["magick", "convert"].find((cmd) => which(cmd) !== null);

/** `-Sta`: the clipboard needs a single-threaded apartment. */
export const POWERSHELL = ["powershell.exe", "-NoProfile", "-NonInteractive", "-Sta", "-Command"];

/**
 * Writes the clipboard's image as PNG to RIG_CLIPBOARD_FILE; exits 1 when there is none. One line
 * with no double quotes, so Windows command-line quoting passes it through unchanged.
 */
export const CLIPBOARD_SCRIPT = [
  "$ErrorActionPreference = 'Stop';",
  "Add-Type -AssemblyName System.Windows.Forms, System.Drawing;",
  "$image = [System.Windows.Forms.Clipboard]::GetImage();",
  "if ($null -eq $image) { exit 1 }",
  "$image.Save($env:RIG_CLIPBOARD_FILE, [System.Drawing.Imaging.ImageFormat]::Png)",
].join(" ");

/**
 * Scales RIG_RESIZE_IN so its longest edge is RIG_RESIZE_MAX, keeping the aspect ratio, and writes
 * RIG_RESIZE_OUT: JPEG for a JPEG, PNG for anything else. Any error exits non-zero.
 */
export const RESIZE_SCRIPT = [
  "$ErrorActionPreference = 'Stop';",
  "Add-Type -AssemblyName System.Drawing;",
  "$max = [int]$env:RIG_RESIZE_MAX;",
  "$source = [System.Drawing.Image]::FromFile($env:RIG_RESIZE_IN);",
  "try {",
  "$scale = [Math]::Min(1.0, $max / [Math]::Max($source.Width, $source.Height));",
  "$width = [Math]::Max(1, [int][Math]::Round($source.Width * $scale));",
  "$height = [Math]::Max(1, [int][Math]::Round($source.Height * $scale));",
  "$target = New-Object System.Drawing.Bitmap -ArgumentList $width, $height;",
  "try {",
  "$graphics = [System.Drawing.Graphics]::FromImage($target);",
  "try {",
  "$graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic;",
  "$graphics.DrawImage($source, 0, 0, $width, $height);",
  "} finally { $graphics.Dispose() }",
  "$jpeg = [System.Drawing.Imaging.ImageFormat]::Jpeg;",
  "$format = if ($source.RawFormat.Equals($jpeg)) { $jpeg } else { [System.Drawing.Imaging.ImageFormat]::Png };",
  "$target.Save($env:RIG_RESIZE_OUT, $format);",
  "} finally { $target.Dispose() }",
  "} finally { $source.Dispose() }",
].join(" ");

/** The clipboard as PNG bytes, or undefined when it holds no image (or the tool isn't there). */
export async function readClipboardPng(d: ImageToolDeps = {}): Promise<Uint8Array | undefined> {
  const platform = d.platform ?? process.platform;
  const win = platform === "win32";
  const which = d.which ?? ((cmd: string) => Bun.which(cmd));
  const run = d.run ?? runQuiet;
  const linux = platform === "linux" ? linuxPaste(which, d.env ?? process.env) : undefined;
  if (platform === "linux" ? !linux : which(win ? "powershell.exe" : "osascript") === null) {
    return undefined;
  }
  const dir = await mkdtemp(join(tmpdir(), "rig-clipboard-"));
  const file = join(dir, "clipboard.png");
  try {
    const code = linux
      ? await run(linux, undefined, file)
      : win
        ? await run([...POWERSHELL, CLIPBOARD_SCRIPT], { ...process.env, RIG_CLIPBOARD_FILE: file })
        : await run([
            "osascript",
            "-e",
            `set f to open for access POSIX file "${file}" with write permission`,
            "-e",
            "try",
            "-e",
            "write (the clipboard as «class PNGf») to f",
            "-e",
            "on error",
            "-e",
            "close access f",
            "-e",
            "error number -1",
            "-e",
            "end try",
            "-e",
            "close access f",
          ]);
    if (code !== 0) return undefined;
    const bytes = await Bun.file(file).bytes();
    return bytes.length > 0 ? bytes : undefined;
  } catch {
    return undefined;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The image scaled so its longest edge is `maxEdge`, or undefined when that couldn't be done. */
export async function shrinkImage(
  bytes: Uint8Array,
  maxEdge: number,
  d: ImageToolDeps = {},
): Promise<Uint8Array | undefined> {
  const platform = d.platform ?? process.platform;
  const win = platform === "win32";
  const which = d.which ?? ((cmd: string) => Bun.which(cmd));
  const run = d.run ?? runQuiet;
  const magick = platform === "linux" ? linuxShrink(which) : undefined;
  if (platform === "linux" ? !magick : which(win ? "powershell.exe" : "sips") === null) {
    return undefined;
  }
  const dir = await mkdtemp(join(tmpdir(), "rig-image-"));
  try {
    const input = join(dir, "in");
    const output = join(dir, "out");
    await writeFile(input, bytes);
    const code = magick
      ? await run([magick, input, "-resize", `${maxEdge}x${maxEdge}>`, output])
      : win
        ? await run([...POWERSHELL, RESIZE_SCRIPT], {
            ...process.env,
            RIG_RESIZE_IN: input,
            RIG_RESIZE_OUT: output,
            RIG_RESIZE_MAX: String(maxEdge),
          })
        : await run(["sips", "-Z", String(maxEdge), input, "--out", output]);
    if (code !== 0) return undefined;
    return await Bun.file(output).bytes();
  } catch {
    return undefined;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function runQuiet(
  cmd: string[],
  env?: Record<string, string | undefined>,
  stdoutFile?: string,
): Promise<number> {
  const proc = Bun.spawn(cmd, {
    stdout: stdoutFile ? Bun.file(stdoutFile) : "ignore",
    stderr: "ignore",
    windowsHide: true,
    ...(env ? { env } : {}),
  });
  return proc.exited;
}
