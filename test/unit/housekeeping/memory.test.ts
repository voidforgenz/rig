import { expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  memoryFolder,
  projectFolderName,
  readIndex,
  saveMemory,
  undoMemory,
} from "../../../src/housekeeping/memory.ts";

const temp = () => mkdtempSync(join(tmpdir(), "rig-memory-"));
const memory = {
  name: "round-to-the-cent",
  type: "project" as const,
  description: "Totals are rounded once, at the end",
  body: "Totals are rounded once, in src/price.ts.",
};

const find = (configDir: string, more: Partial<Parameters<typeof memoryFolder>[0]> = {}) =>
  memoryFolder({
    configDir,
    env: {},
    projectRoot: "/repo/my_shop",
    session: {
      file: join(configDir, "projects", "-repo-my-shop-packages-web", "s.jsonl"),
      cwd: "/repo/my_shop/packages/web",
    },
    ...more,
  });

test("a session in a subfolder shares its repository's memory folder", () => {
  const config = temp();
  expect(find(config)).toEqual({
    ok: true,
    dir: join(config, "projects", "-repo-my-shop", "memory"),
  });
  expect(projectFolderName("C:\\Users\\me\\shop")).toBe("C--Users-me-shop");
});

test("a folder Rig isn't sure of is refused", () => {
  const config = temp();
  const file = join(config, "projects", "some-other-name", "s.jsonl");
  expect(find(config, { session: { file, cwd: "/repo/my_shop" } }).ok).toBe(false);
  expect(find(config, { env: { CLAUDE_CODE_PROJECT_DIR_NAME: "x" } }).ok).toBe(false);
  expect(find(config, { env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } }).ok).toBe(false);
  writeFileSync(join(config, "settings.json"), '{"autoMemoryDirectory":"~/elsewhere"}');
  expect(find(config).ok).toBe(false);
});

test("auto memory turned off for the project is respected", () => {
  const config = temp();
  const root = temp();
  mkdirSync(join(root, ".claude"));
  writeFileSync(join(root, ".claude", "settings.local.json"), '{"autoMemoryEnabled":false}');
  const session = { file: join(config, "projects", projectFolderName(root), "s.jsonl"), cwd: root };
  expect(find(config, { projectRoot: root, session })).toEqual({
    ok: false,
    reason: "Claude Code's auto memory is off",
  });
});

test("a memory is saved with its line in the index, and undo puts everything back", () => {
  const dir = join(temp(), "memory");
  const saved = saveMemory(dir, memory);
  expect(readFileSync(join(dir, "round-to-the-cent.md"), "utf8")).toBe(
    '---\nname: round-to-the-cent\ndescription: "Totals are rounded once, at the end"\nmetadata:\n  type: project\n---\n\nTotals are rounded once, in src/price.ts.\n',
  );
  expect(readIndex(dir)).toBe(
    "- [round-to-the-cent](round-to-the-cent.md): Totals are rounded once, at the end\n",
  );
  undoMemory(saved);
  expect(existsSync(join(dir, "round-to-the-cent.md"))).toBe(false);
  expect(existsSync(join(dir, "MEMORY.md"))).toBe(false);
});

test("an index someone wrote keeps every byte through a save and an undo", () => {
  for (const index of ["# Mine\n- [a](a.md): one", "# Mine\n\n- [a](a.md): one\n\n"]) {
    const dir = temp();
    writeFileSync(join(dir, "MEMORY.md"), index);
    const saved = saveMemory(dir, memory);
    expect(readIndex(dir).startsWith(index)).toBe(true);
    undoMemory(saved);
    expect(readIndex(dir).trimEnd()).toBe(index.trimEnd());
  }
});

test("a memory that exists is never overwritten", () => {
  const dir = temp();
  writeFileSync(join(dir, "round-to-the-cent.md"), "mine");
  expect(() => saveMemory(dir, memory)).toThrow("already exists");
  expect(readFileSync(join(dir, "round-to-the-cent.md"), "utf8")).toBe("mine");
  expect(existsSync(join(dir, "MEMORY.md"))).toBe(false);
});

test("a name can't leave the folder", () => {
  const dir = temp();
  for (const name of ["../x", "a/b", "", ".x", "A", "memory.md", "a\nb", "memory", "con"]) {
    expect(() => saveMemory(dir, { ...memory, name })).toThrow("usable");
  }
});

test("text can't add a field or an index line of its own", () => {
  const dir = temp();
  saveMemory(dir, { ...memory, description: 'one"\n---\n- [evil](evil.md): two' });
  expect(readIndex(dir).split("\n")).toHaveLength(2);
  const file = readFileSync(join(dir, "round-to-the-cent.md"), "utf8");
  expect(file.split("\n---\n")).toHaveLength(2);
});

test("a session in a worktree with auto memory off is skipped", () => {
  const configDir = temp();
  const cwd = temp();
  mkdirSync(join(cwd, ".claude"));
  writeFileSync(join(cwd, ".claude", "settings.local.json"), '{"autoMemoryEnabled": false}');
  expect(find(configDir, { session: { file: "/x/s.jsonl", cwd } })).toMatchObject({
    ok: false,
    reason: "Claude Code's auto memory is off",
  });
});

test("a memory edited since is left alone by undo", () => {
  const dir = temp();
  const saved = saveMemory(dir, memory);
  writeFileSync(saved.file, "edited");
  expect(() => undoMemory(saved)).toThrow("changed since");
  expect(readFileSync(saved.file, "utf8")).toBe("edited");
  expect(readIndex(dir)).toContain("round-to-the-cent");
});

test("a full index is refused before anything is written", () => {
  const dir = temp();
  writeFileSync(join(dir, "MEMORY.md"), "- x\n".repeat(200));
  expect(() => saveMemory(dir, memory)).toThrow("full");
  expect(existsSync(join(dir, "round-to-the-cent.md"))).toBe(false);
});

test.skipIf(process.platform === "win32")("a linked index stays a link", () => {
  const dir = temp();
  const real = join(temp(), "index.md");
  writeFileSync(real, "# Mine\n");
  symlinkSync(real, join(dir, "MEMORY.md"));
  saveMemory(dir, memory);
  expect(lstatSync(join(dir, "MEMORY.md")).isSymbolicLink()).toBe(true);
  expect(readFileSync(real, "utf8")).toContain("round-to-the-cent");
});
