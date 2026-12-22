import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  CLIPBOARD_SCRIPT,
  type ImageToolDeps,
  POWERSHELL,
  RESIZE_SCRIPT,
  readClipboardPng,
  shrinkImage,
} from "../../../src/platform/image-tools.ts";

interface Call {
  cmd: string[];
  env: Record<string, string | undefined> | undefined;
  /** The temp dir the call's files sit in, existing while it runs. */
  dir: string | undefined;
}

/** A fake `run`: records each call; `act` plays the tool (writes the output file) and gives the exit code. */
function tools(
  platform: NodeJS.Platform,
  act: (call: Call) => Promise<number> | number,
  found = true,
) {
  const calls: Call[] = [];
  const looked: string[] = [];
  const deps: ImageToolDeps = {
    platform,
    which: (cmd) => {
      looked.push(cmd);
      return found ? `/bin/${cmd}` : null;
    },
    run: async (cmd, env) => {
      const file =
        env?.RIG_CLIPBOARD_FILE ??
        env?.RIG_RESIZE_IN ??
        cmd.find((a) => a.includes("rig-clipboard-") || a.includes("rig-image-"));
      const pathOf = file?.match(/POSIX file "(.*)"/)?.[1] ?? file;
      const call = { cmd, env, dir: pathOf ? dirname(pathOf) : undefined };
      expect(call.dir && existsSync(call.dir)).toBeTruthy();
      calls.push(call);
      return act(call);
    },
  };
  return { deps, calls, looked };
}

const gone = (call: Call | undefined) =>
  expect(existsSync(call?.dir ?? "/nonexistent")).toBe(false);

describe("readClipboardPng", () => {
  test("darwin: the same osascript as before, the temp file named in the script", async () => {
    const t = tools("darwin", async (call) => {
      await writeFile(`${call.dir}/clipboard.png`, new Uint8Array([1, 2, 3]));
      return 0;
    });
    expect(await readClipboardPng(t.deps)).toEqual(new Uint8Array([1, 2, 3]));
    expect(t.looked).toEqual(["osascript"]);
    const file = `${t.calls[0]?.dir}/clipboard.png`;
    expect(t.calls[0]?.cmd).toEqual([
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
    expect(t.calls[0]?.env).toBeUndefined();
    gone(t.calls[0]);
  });

  test("win32: Windows PowerShell runs a constant script; the file path goes in the environment", async () => {
    const t = tools("win32", async (call) => {
      await writeFile(call.env?.RIG_CLIPBOARD_FILE ?? "", new Uint8Array([9, 8]));
      return 0;
    });
    expect(await readClipboardPng(t.deps)).toEqual(new Uint8Array([9, 8]));
    expect(t.looked).toEqual(["powershell.exe"]);
    const call = t.calls[0];
    expect(call?.cmd).toEqual([...POWERSHELL, CLIPBOARD_SCRIPT]);
    expect(POWERSHELL).toEqual([
      "powershell.exe",
      "-NoProfile",
      "-NonInteractive",
      "-Sta",
      "-Command",
    ]);
    expect(call?.env?.RIG_CLIPBOARD_FILE).toBe(`${call?.dir}/clipboard.png`);
    expect(call?.env?.PATH).toBe(process.env.PATH);
    expect(call?.cmd.join(" ")).not.toContain(call?.dir ?? "?");
    gone(call);
  });

  test("win32 script: reads the clipboard image, saves PNG to the env path, exits 1 with none", () => {
    expect(CLIPBOARD_SCRIPT).toContain("[System.Windows.Forms.Clipboard]::GetImage()");
    expect(CLIPBOARD_SCRIPT).toContain("if ($null -eq $image) { exit 1 }");
    expect(CLIPBOARD_SCRIPT).toContain(
      "$image.Save($env:RIG_CLIPBOARD_FILE, [System.Drawing.Imaging.ImageFormat]::Png)",
    );
    // One line and no double quotes: the argument survives Windows command-line quoting as is.
    expect(CLIPBOARD_SCRIPT).not.toMatch(/["\n]/);
  });

  for (const platform of ["darwin", "win32"] as const) {
    test(`${platform}: no image (the tool fails) gives nothing and removes the temp dir`, async () => {
      const t = tools(platform, () => 1);
      expect(await readClipboardPng(t.deps)).toBeUndefined();
      gone(t.calls[0]);
    });

    test(`${platform}: an empty file gives nothing and is removed`, async () => {
      const t = tools(platform, async (call) => {
        await writeFile(call.env?.RIG_CLIPBOARD_FILE ?? `${call.dir}/clipboard.png`, "");
        return 0;
      });
      expect(await readClipboardPng(t.deps)).toBeUndefined();
      gone(t.calls[0]);
    });

    test(`${platform}: a tool that throws gives nothing and removes the temp dir`, async () => {
      const t = tools(platform, () => {
        throw new Error("spawn failed");
      });
      expect(await readClipboardPng(t.deps)).toBeUndefined();
      gone(t.calls[0]);
    });

    test(`${platform}: a missing tool gives nothing and runs nothing`, async () => {
      const t = tools(platform, () => 0, false);
      expect(await readClipboardPng(t.deps)).toBeUndefined();
      expect(t.calls).toEqual([]);
    });
  }
});

describe("shrinkImage", () => {
  test("darwin: the same sips -Z as before", async () => {
    const t = tools("darwin", async (call) => {
      expect(readFileSync(`${call.dir}/in`)).toEqual(Buffer.from([1, 2, 3]));
      await writeFile(`${call.dir}/out`, new Uint8Array([4]));
      return 0;
    });
    expect(await shrinkImage(new Uint8Array([1, 2, 3]), 2000, t.deps)).toEqual(new Uint8Array([4]));
    expect(t.looked).toEqual(["sips"]);
    const dir = t.calls[0]?.dir;
    expect(t.calls[0]?.cmd).toEqual(["sips", "-Z", "2000", `${dir}/in`, "--out", `${dir}/out`]);
    expect(t.calls[0]?.env).toBeUndefined();
    gone(t.calls[0]);
  });

  test("win32: PowerShell's constant script; paths and the size go in the environment", async () => {
    const t = tools("win32", async (call) => {
      expect(readFileSync(call.env?.RIG_RESIZE_IN ?? "")).toEqual(Buffer.from([1, 2, 3]));
      await writeFile(call.env?.RIG_RESIZE_OUT ?? "", new Uint8Array([5]));
      return 0;
    });
    expect(await shrinkImage(new Uint8Array([1, 2, 3]), 2000, t.deps)).toEqual(new Uint8Array([5]));
    expect(t.looked).toEqual(["powershell.exe"]);
    const call = t.calls[0];
    expect(call?.cmd).toEqual([...POWERSHELL, RESIZE_SCRIPT]);
    expect(call?.env?.RIG_RESIZE_IN).toBe(`${call?.dir}/in`);
    expect(call?.env?.RIG_RESIZE_OUT).toBe(`${call?.dir}/out`);
    expect(call?.env?.RIG_RESIZE_MAX).toBe("2000");
    expect(call?.env?.PATH).toBe(process.env.PATH);
    gone(call);
  });

  test("win32 script: longest edge to the max, aspect kept, JPEG stays JPEG, else PNG", () => {
    for (const part of [
      "Add-Type -AssemblyName System.Drawing;",
      "[System.Drawing.Image]::FromFile($env:RIG_RESIZE_IN)",
      "$scale = [Math]::Min(1.0, $max / [Math]::Max($source.Width, $source.Height));",
      "$width = [Math]::Max(1, [int][Math]::Round($source.Width * $scale));",
      "$height = [Math]::Max(1, [int][Math]::Round($source.Height * $scale));",
      "$graphics.DrawImage($source, 0, 0, $width, $height);",
      "if ($source.RawFormat.Equals($jpeg)) { $jpeg } else { [System.Drawing.Imaging.ImageFormat]::Png }",
      "$target.Save($env:RIG_RESIZE_OUT, $format);",
    ]) {
      expect(RESIZE_SCRIPT).toContain(part);
    }
    expect(RESIZE_SCRIPT).not.toMatch(/["\n]/);
  });

  for (const platform of ["darwin", "win32"] as const) {
    test(`${platform}: a failed resize gives nothing and removes the temp dir`, async () => {
      const t = tools(platform, () => 1);
      expect(await shrinkImage(new Uint8Array([1]), 2000, t.deps)).toBeUndefined();
      gone(t.calls[0]);
    });

    test(`${platform}: a tool that throws gives nothing and removes the temp dir`, async () => {
      const t = tools(platform, () => {
        throw new Error("spawn failed");
      });
      expect(await shrinkImage(new Uint8Array([1]), 2000, t.deps)).toBeUndefined();
      gone(t.calls[0]);
    });

    test(`${platform}: a missing tool gives nothing and runs nothing`, async () => {
      const t = tools(platform, () => 0, false);
      expect(await shrinkImage(new Uint8Array([1]), 2000, t.deps)).toBeUndefined();
      expect(t.calls).toEqual([]);
    });
  }
});

/** Linux's tools: only those in `installed` are found; `act` plays them. */
function linux(
  installed: string[],
  act: (cmd: string[], stdoutFile: string | undefined) => Promise<number>,
  env: Record<string, string | undefined> = {},
) {
  const calls: string[][] = [];
  let dir: string | undefined;
  const deps: ImageToolDeps = {
    platform: "linux",
    env,
    which: (cmd) => (installed.includes(cmd) ? `/usr/bin/${cmd}` : null),
    run: async (cmd, _env, stdoutFile) => {
      calls.push(cmd);
      dir = dirname(stdoutFile ?? cmd.at(-1) ?? "");
      expect(existsSync(dir)).toBe(true);
      return act(cmd, stdoutFile);
    },
  };
  return { deps, calls, dir: () => dir ?? "/" };
}

describe("on linux", () => {
  const wayland = { WAYLAND_DISPLAY: "wayland-0" };
  const paste = async (_cmd: string[], file: string | undefined) => {
    await writeFile(file ?? "", new Uint8Array([7, 7]));
    return 0;
  };

  test("the clipboard on Wayland: wl-paste, its output kept in the temp file", async () => {
    const t = linux(["wl-paste", "xclip"], paste, wayland);
    expect(await readClipboardPng(t.deps)).toEqual(new Uint8Array([7, 7]));
    expect(t.calls).toEqual([["wl-paste", "--no-newline", "--type", "image/png"]]);
    expect(existsSync(t.dir())).toBe(false);
  });

  test("the clipboard on X11, or on Wayland without wl-paste: xclip", async () => {
    const xclip = ["xclip", "-selection", "clipboard", "-t", "image/png", "-o"];
    for (const t of [linux(["wl-paste", "xclip"], paste), linux(["xclip"], paste, wayland)]) {
      expect(await readClipboardPng(t.deps)).toEqual(new Uint8Array([7, 7]));
      expect(t.calls).toEqual([xclip]);
    }
  });

  test("no clipboard tool, no image or an empty answer gives nothing", async () => {
    const none = linux([], paste, wayland);
    expect(await readClipboardPng(none.deps)).toBeUndefined();
    expect(none.calls).toEqual([]);
    expect(await readClipboardPng(linux(["xclip"], async () => 1).deps)).toBeUndefined();
    const empty = linux(["xclip"], async (_cmd, file) => {
      await writeFile(file ?? "", "");
      return 0;
    });
    expect(await readClipboardPng(empty.deps)).toBeUndefined();
  });

  test("shrinking: ImageMagick 7's magick, else version 6's convert, only ever smaller", async () => {
    for (const [installed, tool] of [
      [["magick", "convert"], "magick"],
      [["convert"], "convert"],
    ] as const) {
      const t = linux([...installed], async (cmd) => {
        await writeFile(cmd.at(-1) ?? "", new Uint8Array([4]));
        return 0;
      });
      expect(await shrinkImage(new Uint8Array([1]), 2000, t.deps)).toEqual(new Uint8Array([4]));
      expect(t.calls).toEqual([[tool, `${t.dir()}/in`, "-resize", "2000x2000>", `${t.dir()}/out`]]);
      expect(existsSync(t.dir())).toBe(false);
    }
  });

  test("shrinking without ImageMagick gives nothing and runs nothing", async () => {
    const t = linux([], async () => 0);
    expect(await shrinkImage(new Uint8Array([1]), 2000, t.deps)).toBeUndefined();
    expect(t.calls).toEqual([]);
  });
});
