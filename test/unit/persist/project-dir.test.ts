import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureProjectDir, isRigHome, projectDir } from "../../../src/persist/project-dir.ts";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

const tempRoot = () => {
  const dir = mkdtempSync(join(tmpdir(), "rig-project-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const GITIGNORE = `# Written by Rig. config.toml is meant to be committed; the rest is per machine.
notes.md
score.json
open-loops.md
*.tmp
`;

test("projectDir is .rig in the project root", () => {
  expect(projectDir("/a/b")).toBe("/a/b/.rig");
});

test("isRigHome: the project's .rig folder is Rig's own home (Rig started in ~)", () => {
  const root = tempRoot();
  expect(isRigHome(root, join(root, ".rig"))).toBe(true);
  expect(isRigHome(root, `${root}/./.rig/`)).toBe(true);
  expect(isRigHome(root, join(root, "other"))).toBe(false);
});

test("ensureProjectDir creates .rig with the gitignore", () => {
  const root = tempRoot();
  ensureProjectDir(root);
  expect(readdirSync(join(root, ".rig"))).toEqual([".gitignore"]);
  expect(readFileSync(join(root, ".rig", ".gitignore"), "utf8")).toBe(GITIGNORE);
});

test("ensureProjectDir never overwrites an existing gitignore", () => {
  const root = tempRoot();
  ensureProjectDir(root);
  writeFileSync(join(root, ".rig", ".gitignore"), "mine\n");
  ensureProjectDir(root);
  expect(readFileSync(join(root, ".rig", ".gitignore"), "utf8")).toBe("mine\n");
});
