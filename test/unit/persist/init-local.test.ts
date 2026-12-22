import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initLocal, localConfigDir } from "../../../src/persist/init-local.ts";

const home = () => join(mkdtempSync(join(tmpdir(), "rig-init-")), "nested", ".rig");

describe("rig init-local", () => {
  test("creates the config dir with short rules and nothing else, even if ~/.rig is new", () => {
    const root = home();
    const result = initLocal(root, "darwin");
    expect(result.ok).toBe(true);
    const dir = localConfigDir(root);
    expect(result.message).toContain(dir);
    expect(readdirSync(dir)).toEqual(["CLAUDE.md"]);
    const rules = readFileSync(join(dir, "CLAUDE.md"), "utf8");
    expect(rules.split("\n").length).toBeLessThan(15);
    expect(rules).toContain("local model");
  });

  test("refuses when the dir exists and leaves its contents alone", () => {
    const root = home();
    const dir = localConfigDir(root);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "CLAUDE.md"), "mine");
    writeFileSync(join(dir, "other.txt"), "keep");
    const result = initLocal(root, "darwin");
    expect(result.ok).toBe(false);
    expect(result.message).toContain("already exists");
    expect(result.message).toContain(dir);
    expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toBe("mine");
    expect(readdirSync(dir).sort()).toEqual(["CLAUDE.md", "other.txt"]);
  });

  test("refuses when a plain file has that name", () => {
    const root = home();
    mkdirSync(root, { recursive: true });
    writeFileSync(localConfigDir(root), "a file");
    expect(initLocal(root, "darwin").ok).toBe(false);
    expect(readFileSync(localConfigDir(root), "utf8")).toBe("a file");
  });

  test("win32: refuses with the note and creates nothing", () => {
    const root = home();
    expect(initLocal(root, "win32")).toEqual({
      ok: false,
      message: "Local models are only available on a Mac for now.",
    });
    expect(existsSync(root)).toBe(false);
  });

  test("a second run refuses rather than rewriting the first", () => {
    const root = home();
    expect(initLocal(root, "darwin").ok).toBe(true);
    expect(initLocal(root, "darwin").ok).toBe(false);
    expect(existsSync(join(localConfigDir(root), "CLAUDE.md"))).toBe(true);
  });
});
