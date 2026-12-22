import { describe, expect, test } from "bun:test";
import {
  claudeProjectDirs,
  claudeProjectName,
  hardenedRuntime,
  newRunLogs,
  parseSmokeArgs,
  teamIdentifier,
} from "../../../scripts/smoke-lib.ts";

describe("parseSmokeArgs", () => {
  test("no argument: one real Claude turn", () => {
    expect(parseSmokeArgs([])).toEqual({ turn: true });
  });

  test("--no-turn skips the Claude turn", () => {
    expect(parseSmokeArgs(["--no-turn"])).toEqual({ turn: false });
  });

  test("anything else fails and names the option", () => {
    expect(() => parseSmokeArgs(["--noturn"])).toThrow(
      'Unknown argument "--noturn". Usage: bun run smoke:binary [--no-turn]',
    );
  });
});

describe("newRunLogs", () => {
  test("only logs that appeared during the run and carry one of its pids", () => {
    const before = new Set(["rig-2026-11-01T00-00-00-000Z-4242.log", "adapter-old-4242.log"]);
    const now = [
      ...before,
      "rig-2026-12-14T00-00-00-000Z-4242.log",
      "adapter-2026-12-14T00-00-01-000Z-4242.log",
      "rig-2026-12-14T00-00-02-000Z-999.log",
      "rig-2026-12-14T00-00-03-000Z-14242.log",
    ];
    expect(newRunLogs(before, now, [4242, 17])).toEqual([
      "rig-2026-12-14T00-00-00-000Z-4242.log",
      "adapter-2026-12-14T00-00-01-000Z-4242.log",
    ]);
  });

  test("an old log with the same pid is never the run's", () => {
    expect(newRunLogs(new Set(["rig-x-4242.log"]), ["rig-x-4242.log"], [4242])).toEqual([]);
  });
});

describe("claudeProjectDirs", () => {
  const tmp = "/private/var/folders/ab/cd7_x1/T/rig-smoke-BBB";
  const own = "-private-var-folders-ab-cd7-x1-T-rig-smoke-BBB";

  test("Claude Code's folder name for a path: every non-alphanumeric character is a dash", () => {
    expect(claudeProjectName(`${tmp}/work`)).toBe(`${own}-work`);
  });

  test("only new folders for the temp dir itself or a path below it", () => {
    const before = new Set([`${own}-old`, "-Users-tess-proj"]);
    const now = [
      ...before,
      own,
      `${own}-work`,
      `${own}-home-usage-probe`,
      `${own}X-work`,
      `-elsewhere${own}-work`,
      "-private-var-folders-ab-cd7-x1-T-rig-smoke-AAA-work",
    ];
    expect(claudeProjectDirs(before, now, tmp)).toEqual([
      own,
      `${own}-work`,
      `${own}-home-usage-probe`,
    ]);
  });
});

describe("codesign display", () => {
  const hardened = [
    "Executable=/x/rig-darwin-arm64",
    "CodeDirectory v=20500 size=215772 flags=0x10000(runtime) hashes=6732+7 location=embedded",
    "Authority=Developer ID Application: Example Ltd (TEAM123456)",
    "TeamIdentifier=TEAM123456",
  ].join("\n");
  const adhoc = [
    "CodeDirectory v=20400 size=861886 flags=0x20002(adhoc,linker-signed) hashes=26931+0",
    "Signature=adhoc",
    "TeamIdentifier=not set",
  ].join("\n");

  test("the hardened-runtime flag", () => {
    expect(hardenedRuntime(hardened)).toBe(true);
    expect(hardenedRuntime(adhoc)).toBe(false);
    expect(hardenedRuntime("code object is not signed at all")).toBe(false);
  });

  test("the team id, none for ad-hoc or unsigned code", () => {
    expect(teamIdentifier(hardened)).toBe("TEAM123456");
    expect(teamIdentifier(adhoc)).toBeUndefined();
    expect(teamIdentifier("")).toBeUndefined();
  });
});
