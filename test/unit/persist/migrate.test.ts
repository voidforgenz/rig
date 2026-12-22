import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { legacyProjectDir, migrateProjectFiles } from "../../../src/persist/migrate.ts";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

const temp = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const NOW = new Date(2026, 10, 17, 9, 30);

/** A Rig home with the old per-project folder holding `files`, and an empty project root. */
function setup(files: Record<string, string>) {
  const home = temp("rig-home-");
  const root = temp("rig-root-");
  const old = legacyProjectDir(home, root);
  mkdirSync(old, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(old, name), text);
  return { home, root, old };
}

const errno = (code: string) => Object.assign(new Error(code), { code });

test("legacyProjectDir is projects/<slug> under Rig's home", () => {
  expect(legacyProjectDir("/h/.rig", "/a/b")).toBe("/h/.rig/projects/-a-b");
});

describe("migrateProjectFiles", () => {
  test("moves notes and score into .rig and leaves a README in the old folder", () => {
    const { home, root, old } = setup({
      "notes.md": "- next: APP-151\n",
      "score.json": "{}\n",
      "other.txt": "keep",
    });
    expect(migrateProjectFiles(home, root, { now: NOW })).toEqual([]);
    expect(readFileSync(join(root, ".rig", "notes.md"), "utf8")).toBe("- next: APP-151\n");
    expect(readFileSync(join(root, ".rig", "score.json"), "utf8")).toBe("{}\n");
    expect(readdirSync(old).sort()).toEqual(["README.md", "other.txt"]);
    expect(readFileSync(join(old, "README.md"), "utf8")).toBe(
      `Rig moved this project's notes and score to ${root}/.rig/ on 2026-11-17.\n`,
    );
  });

  test("moves only what is there", () => {
    const { home, root } = setup({ "score.json": "{}\n" });
    expect(migrateProjectFiles(home, root, { now: NOW })).toEqual([]);
    expect(existsSync(join(root, ".rig", "score.json"))).toBe(true);
    expect(existsSync(join(root, ".rig", "notes.md"))).toBe(false);
  });

  test("when both copies exist, moves nothing and warns", () => {
    const { home, root, old } = setup({ "notes.md": "old" });
    mkdirSync(join(root, ".rig"));
    writeFileSync(join(root, ".rig", "notes.md"), "new");
    const warnings = migrateProjectFiles(home, root, { now: NOW });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(join(old, "notes.md"));
    expect(warnings[0]).toContain(join(root, ".rig", "notes.md"));
    expect(readFileSync(join(old, "notes.md"), "utf8")).toBe("old");
    expect(readFileSync(join(root, ".rig", "notes.md"), "utf8")).toBe("new");
    expect(existsSync(join(old, "README.md"))).toBe(false);
  });

  test("with neither the old folder nor files, does nothing", () => {
    const home = temp("rig-home-");
    const root = temp("rig-root-");
    expect(migrateProjectFiles(home, root, { now: NOW })).toEqual([]);
    expect(existsSync(join(home, "projects"))).toBe(false);
    expect(existsSync(join(root, ".rig"))).toBe(false);
  });

  test("across volumes (EXDEV), copies then removes the old file", () => {
    const { home, root, old } = setup({ "notes.md": "far" });
    const rename = () => {
      throw errno("EXDEV");
    };
    expect(migrateProjectFiles(home, root, { now: NOW, rename })).toEqual([]);
    expect(readFileSync(join(root, ".rig", "notes.md"), "utf8")).toBe("far");
    expect(existsSync(join(old, "notes.md"))).toBe(false);
    expect(existsSync(join(old, "README.md"))).toBe(true);
  });

  test("across volumes, a copy that fails midway leaves no notes.md, no temp file, and the source", () => {
    const { home, root, old } = setup({ "notes.md": "far and long" });
    const rename = (from: string, to: string) => {
      if (from === join(old, "notes.md")) throw errno("EXDEV");
      renameSync(from, to);
    };
    const copy = (_from: string, to: string) => {
      writeFileSync(to, "far"); // truncated
      throw errno("ENOSPC");
    };
    const warnings = migrateProjectFiles(home, root, { now: NOW, rename, copy });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("ENOSPC");
    expect(existsSync(join(root, ".rig", "notes.md"))).toBe(false);
    expect(readdirSync(join(root, ".rig"))).toEqual([]);
    expect(readFileSync(join(old, "notes.md"), "utf8")).toBe("far and long");
    expect(existsSync(join(old, "README.md"))).toBe(false);
  });

  test("never overwrites an existing README in the old folder", () => {
    const { home, root, old } = setup({ "notes.md": "a", "README.md": "mine" });
    expect(migrateProjectFiles(home, root, { now: NOW })).toEqual([]);
    expect(readFileSync(join(old, "README.md"), "utf8")).toBe("mine");
  });

  test("a second run after the move changes nothing", () => {
    const { home, root, old } = setup({ "notes.md": "a" });
    migrateProjectFiles(home, root, { now: NOW });
    const readme = readFileSync(join(old, "README.md"), "utf8");
    expect(migrateProjectFiles(home, root, { now: new Date(2027, 0, 1) })).toEqual([]);
    expect(readFileSync(join(old, "README.md"), "utf8")).toBe(readme);
    expect(readFileSync(join(root, ".rig", "notes.md"), "utf8")).toBe("a");
  });

  test("another window moving first (ENOENT, EEXIST) is not an error", () => {
    const { home, root, old } = setup({ "notes.md": "a", "score.json": "{}" });
    // The other window wins the notes; the score's copy fallback finds the file already there.
    const rename = (from: string, to: string) => {
      if (from.endsWith("notes.md")) {
        renameSync(from, to);
        throw errno("ENOENT");
      }
      writeFileSync(to, "{}");
      throw errno("EXDEV");
    };
    expect(migrateProjectFiles(home, root, { now: NOW, rename })).toEqual([]);
    expect(readFileSync(join(root, ".rig", "notes.md"), "utf8")).toBe("a");
    expect(existsSync(join(old, "notes.md"))).toBe(false);
  });

  test("any other disk error is a warning, never a throw", () => {
    const { home, root } = setup({ "notes.md": "a" });
    const rename = () => {
      throw errno("EACCES");
    };
    const warnings = migrateProjectFiles(home, root, { now: NOW, rename });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("EACCES");
  });
});
