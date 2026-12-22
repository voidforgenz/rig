import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { claudeConfigDir, ownCopyNotices } from "../../../src/bundle/own-copy.ts";

let root: string;
let bundle: string;
let config: string;

function put(base: string, rel: string, text: string) {
  const file = join(base, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rig-own-copy-"));
  bundle = join(root, "bundle");
  config = join(root, "home", ".claude");
  put(bundle, "skills/do/SKILL.md", "one");
  put(bundle, "skills/do/references/a.md", "two");
  mkdirSync(config, { recursive: true });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const run = (extra: Partial<Parameters<typeof ownCopyNotices>[0]> = {}) =>
  ownCopyNotices({ configDir: config, bundleDir: bundle, home: join(root, "home"), ...extra });

describe("ownCopyNotices", () => {
  test("a differing own copy gives one notice with the exact text", () => {
    put(config, "skills/do/SKILL.md", "changed");
    put(config, "skills/do/references/a.md", "two");
    expect(run()).toEqual([
      "Your own /do in ~/.claude/skills/do is used, not Rig's bundled one: they differ.",
    ]);
  });

  test("a different set of files differs", () => {
    put(config, "skills/do/SKILL.md", "one");
    put(config, "skills/do/references/a.md", "two");
    put(config, "skills/do/extra.md", "x");
    expect(run()).toHaveLength(1);
  });

  test("the same files give nothing", () => {
    put(config, "skills/do/SKILL.md", "one");
    put(config, "skills/do/references/a.md", "two");
    expect(run()).toEqual([]);
  });

  test("a symlink to the bundle's folder gives nothing", () => {
    mkdirSync(join(config, "skills"), { recursive: true });
    symlinkSync(join(bundle, "skills/do"), join(config, "skills/do"));
    expect(run()).toEqual([]);
  });

  test("a missing own copy gives nothing", () => {
    expect(run()).toEqual([]);
  });

  test("an unreadable own copy gives nothing", () => {
    mkdirSync(join(config, "skills"), { recursive: true });
    symlinkSync(join(root, "nowhere"), join(config, "skills/do"));
    expect(run()).toEqual([]);
  });

  test("the notice shows the config folder as given when outside home", () => {
    put(config, "skills/do/SKILL.md", "changed");
    expect(run({ home: join(root, "elsewhere") })).toEqual([
      `Your own /do in ${config}/skills/do is used, not Rig's bundled one: they differ.`,
    ]);
  });

  test("win32 shows the path with backslashes", () => {
    put(config, "skills/do/SKILL.md", "changed");
    expect(run({ platform: "win32" })).toEqual([
      "Your own /do in ~\\.claude\\skills\\do is used, not Rig's bundled one: they differ.",
    ]);
  });
});

describe("claudeConfigDir", () => {
  test("CLAUDE_CONFIG_DIR wins, else <home>/.claude", () => {
    expect(claudeConfigDir({ CLAUDE_CONFIG_DIR: "/c" }, "/h")).toBe("/c");
    expect(claudeConfigDir({}, "/h")).toBe("/h/.claude");
    expect(claudeConfigDir({ CLAUDE_CONFIG_DIR: "" }, "/h")).toBe("/h/.claude");
  });
});
