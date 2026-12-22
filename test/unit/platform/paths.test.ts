import { describe, expect, test } from "bun:test";
import { posix, win32 } from "node:path";
import {
  basename,
  dirPrefixLength,
  isAbsolutePath,
  isHomePath,
  isSeparator,
  isWithin,
  lastSegments,
  nodePath,
  splitPath,
  tildeHome,
} from "../../../src/platform/paths.ts";

describe("splitPath", () => {
  test.each([
    ["darwin", "src/ui/app.tsx", ["src", "ui", "app.tsx"]],
    ["darwin", "/a/b/", ["", "a", "b", ""]],
    ["darwin", "a\\ b/c\\d.png", ["a\\ b", "c\\d.png"]],
    ["linux", "a\\b", ["a\\b"]],
    ["win32", "C:\\Users\\tess\\a.ts", ["C:", "Users", "tess", "a.ts"]],
    ["win32", "c:/users/tess/a.ts", ["c:", "users", "tess", "a.ts"]],
    ["win32", "src\\ui/app.tsx", ["src", "ui", "app.tsx"]],
    ["win32", "\\\\server\\share\\x", ["", "", "server", "share", "x"]],
  ] as const)("%s %p", (platform, path, want) => {
    expect(splitPath(path, platform)).toEqual([...want]);
  });
});

describe("basename and lastSegments", () => {
  test.each([
    ["darwin", "src/ui/app.tsx", 1, "app.tsx"],
    ["darwin", "src/ui/app.tsx", 2, "ui/app.tsx"],
    ["darwin", "a.ts", 2, "a.ts"],
    ["darwin", "/a", 2, "/a"],
    ["darwin", "a/b/", 1, ""],
    ["darwin", "dir\\name.ts", 1, "dir\\name.ts"],
    ["win32", "C:\\Users\\tess\\app.tsx", 1, "app.tsx"],
    ["win32", "C:\\Users\\tess\\app.tsx", 2, "tess\\app.tsx"],
    ["win32", "src/ui\\app.tsx", 2, "ui\\app.tsx"],
    ["win32", "src\\ui/app.tsx", 2, "ui/app.tsx"],
    ["win32", "C:\\My Files\\shot one.png", 1, "shot one.png"],
    ["win32", "\\\\server\\share", 1, "share"],
    ["win32", "a.ts", 1, "a.ts"],
  ] as const)("%s %p, last %p", (platform, path, n, want) => {
    expect(lastSegments(path, n, platform)).toBe(want);
    if (n === 1) expect(basename(path, platform)).toBe(want);
  });

  test("posix matches split on `/`", () => {
    for (const p of ["a", "a/b", "/a/b/c", "a//b", "/", "", "x/"]) {
      expect(basename(p, "darwin")).toBe(p.split("/").at(-1) ?? p);
      expect(lastSegments(p, 2, "darwin")).toBe(p.split("/").slice(-2).join("/"));
    }
  });
});

describe("isSeparator", () => {
  test("a backslash separates only on win32", () => {
    expect(isSeparator("/", "darwin")).toBe(true);
    expect(isSeparator("\\", "darwin")).toBe(false);
    expect(isSeparator("/", "win32")).toBe(true);
    expect(isSeparator("\\", "win32")).toBe(true);
    expect(isSeparator("a", "win32")).toBe(false);
    expect(isSeparator(undefined, "win32")).toBe(false);
  });
});

describe("isAbsolutePath", () => {
  test.each([
    ["darwin", "/Users/tess/a.ts", true],
    ["darwin", "src/a.ts", false],
    ["darwin", "~/a.ts", false],
    ["darwin", "C:\\Users\\a.ts", false],
    ["darwin", "C:/Users/a.ts", false],
    ["darwin", "\\\\server\\share", false],
    ["win32", "C:\\Users\\a.ts", true],
    ["win32", "c:\\users\\a.ts", true],
    ["win32", "C:/Users/a.ts", true],
    ["win32", "\\\\server\\share\\a.ts", true],
    ["win32", "/c/Users/a.ts", true],
    ["win32", "\\Windows", true],
    ["win32", "C:a.ts", false],
    ["win32", "src\\a.ts", false],
    ["win32", "~\\a.ts", false],
    ["win32", "1:\\a", false],
  ] as const)("%s %p: %p", (platform, path, want) => {
    expect(isAbsolutePath(path, platform)).toBe(want);
  });
});

describe("isHomePath", () => {
  test.each([
    ["darwin", "~", true],
    ["darwin", "~/a", true],
    ["darwin", "~\\a", false],
    ["darwin", "~tess/a", false],
    ["win32", "~", true],
    ["win32", "~/a", true],
    ["win32", "~\\a", true],
    ["win32", "~a", false],
  ] as const)("%s %p: %p", (platform, path, want) => {
    expect(isHomePath(path, platform)).toBe(want);
  });
});

describe("isWithin", () => {
  test.each([
    ["darwin", "/repo", "/repo", true],
    ["darwin", "/repo/src/a.ts", "/repo", true],
    ["darwin", "/repo-other/a.ts", "/repo", false],
    ["darwin", "/Repo/a.ts", "/repo", false],
    ["darwin", "/repo\\a.ts", "/repo", false],
    ["win32", "C:\\repo\\src\\a.ts", "C:\\repo", true],
    ["win32", "c:\\Repo\\src", "C:\\repo", true],
    ["win32", "C:/repo/src", "C:\\repo", true],
    ["win32", "C:\\repo", "c:/REPO", true],
    ["win32", "C:\\repo-other\\a.ts", "C:\\repo", false],
    ["win32", "D:\\repo\\a.ts", "C:\\repo", false],
    ["win32", "C:\\a.ts", "C:\\", true],
  ] as const)("%s %p in %p: %p", (platform, path, dir, want) => {
    expect(isWithin(path, dir, platform)).toBe(want);
  });
});

describe("tildeHome", () => {
  test.each([
    ["darwin", "/Users/tess/.local/bin/claude", "/Users/tess", "~/.local/bin/claude"],
    ["darwin", "/Users/tess/.local/bin/claude", "/Users/tess/", "~/.local/bin/claude"],
    ["darwin", "/Users/tess", "/Users/tess", "~"],
    ["darwin", "/usr/local/bin/claude", "/Users/tess", "/usr/local/bin/claude"],
    ["darwin", "/Users/tessx/claude", "/Users/tess", "/Users/tessx/claude"],
    ["darwin", "/Users/Tess/claude", "/Users/tess", "/Users/Tess/claude"],
    ["darwin", "claude", "/Users/tess", "claude"],
    ["darwin", "/claude", "/", "/claude"],
    ["darwin", "/Users/tess/claude", undefined, "/Users/tess/claude"],
    [
      "win32",
      "C:\\Users\\tess\\AppData\\Roaming\\npm\\claude.cmd",
      "C:\\Users\\tess",
      "~\\AppData\\Roaming\\npm\\claude.cmd",
    ],
    ["win32", "c:/users/TESS/.local/bin/claude.exe", "C:\\Users\\tess", "~/.local/bin/claude.exe"],
    ["win32", "C:\\Program Files\\claude.exe", "C:\\Users\\tess", "C:\\Program Files\\claude.exe"],
    ["win32", "C:\\Users\\tessx\\claude.exe", "C:\\Users\\tess", "C:\\Users\\tessx\\claude.exe"],
    ["win32", "C:\\tools\\claude.exe", "C:\\", "C:\\tools\\claude.exe"],
  ] as const)("%s %p under %p: %p", (platform, path, home, want) => {
    expect(tildeHome(path, home, platform)).toBe(want);
  });
});

describe("nodePath", () => {
  test("win32 or posix by platform", () => {
    expect(nodePath("win32")).toBe(win32);
    expect(nodePath("darwin")).toBe(posix);
    expect(nodePath("linux")).toBe(posix);
  });
});

describe("doubled separators on win32", () => {
  test.each([
    ["C:\\\\repo\\\\src\\\\a.ts", "C:\\repo", true],
    ["C:\\repo\\\\src", "C:\\\\repo", true],
    ["C://repo//src", "C:\\repo", true],
    ["C:\\\\repo-other\\\\a.ts", "C:\\repo", false],
  ] as const)("%p in %p: %p", (path, dir, want) => {
    expect(isWithin(path, dir, "win32")).toBe(want);
  });

  test.each([
    ["C:\\\\Users\\\\alice\\\\x", "C:\\Users\\alice", 16],
    ["c:\\users\\ALICE", "C:\\Users\\alice", 14],
    ["C:\\Users\\alice\\x", "C:\\Users\\alice\\", 14],
    ["C:\\a.ts", "C:\\", 2],
    ["C:\\Users\\alicex", "C:\\Users\\alice", undefined],
  ] as const)("%p starts with %p for %p characters", (path, dir, want) => {
    expect(dirPrefixLength(path, dir, "win32")).toBe(want);
  });

  test("posix: the plain prefix, no runs", () => {
    expect(dirPrefixLength("/repo/a", "/repo", "darwin")).toBe(5);
    expect(dirPrefixLength("/repo", "/repo", "darwin")).toBe(5);
    expect(dirPrefixLength("/repo//a", "/repo/", "darwin")).toBe(6);
    expect(dirPrefixLength("/repox", "/repo", "darwin")).toBe(undefined);
    expect(isWithin("/repo//a", "/repo", "darwin")).toBe(true);
  });
});
