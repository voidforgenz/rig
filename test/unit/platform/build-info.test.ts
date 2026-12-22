import { describe, expect, test } from "bun:test";
import { readClaudeVersion, readCommit, versionLine } from "../../../src/platform/build-info.ts";

const throws = async () => {
  throw new Error("not found");
};

test("versionLine: the version, and the commit when it is known", () => {
  expect(versionLine("1.2.3", { hash: "a1b2c3d", date: "2026-12-22" })).toBe(
    "rig 1.2.3 (a1b2c3d 2026-12-22)",
  );
  expect(versionLine("1.2.3", undefined)).toBe("rig 1.2.3");
});

describe("readCommit", () => {
  const git = (stdout: string, code = 0) => readCommit(async () => ({ code, stdout }));

  test("gives the short hash and the date", async () => {
    expect(await git("a1b2c3d 2026-12-22\n")).toEqual({ hash: "a1b2c3d", date: "2026-12-22" });
  });

  test("nothing outside a repo, on odd output or without git", async () => {
    expect(await git("", 128)).toBeUndefined();
    expect(await git("what")).toBeUndefined();
    expect(await readCommit(throws)).toBeUndefined();
  });
});

describe("readClaudeVersion", () => {
  const claude = (stdout: string, exitCode = 0) =>
    readClaudeVersion(async () => ({ exitCode, stdout, stderr: "" }));

  test("gives the bare version", async () => {
    expect(await claude("2.1.354 (Claude Code)\n")).toBe("2.1.354");
  });

  test("nothing when it fails or does not start", async () => {
    expect(await claude("2.1.354", 1)).toBeUndefined();
    expect(await readClaudeVersion(throws)).toBeUndefined();
  });
});
