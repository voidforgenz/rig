import { expect, test } from "bun:test";
import { join } from "node:path";
import { COMPILED, selfCommand, sourceDir, userArgs } from "../../../src/platform/self.ts";

const SRC = join(import.meta.dir, "..", "..", "..", "src");

test("from source Rig is not a compiled binary", () => {
  expect(COMPILED).toBe(false);
});

test("selfCommand runs src/main.ts again under the current Bun", () => {
  expect(selfCommand()).toEqual({
    command: process.execPath,
    args: [join(SRC, "main.ts")],
  });
});

test("compiled, selfCommand is the binary alone: its entry is built in", () => {
  expect(selfCommand(true, "/opt/rig/rig")).toEqual({ command: "/opt/rig/rig", args: [] });
  expect(selfCommand(true, "C:\\Tools\\rig.exe")).toEqual({
    command: "C:\\Tools\\rig.exe",
    args: [],
  });
});

test("userArgs drops the runtime and entry, from source and in a binary", () => {
  expect(userArgs(["/usr/local/bin/bun", "/repo/src/main.ts", "init-local"])).toEqual([
    "init-local",
  ]);
  expect(userArgs(["bun", "/$bunfs/root/rig", "init-local", "--x"])).toEqual(["init-local", "--x"]);
  expect(userArgs(["bun", "B:\\~BUN\\root\\rig.exe"])).toEqual([]);
});

test("the source watcher has Rig's source folder from source, and nothing in a binary", () => {
  expect(sourceDir()).toBe(SRC);
  expect(sourceDir(false)).toBe(SRC);
  expect(sourceDir(true)).toBeUndefined();
});
