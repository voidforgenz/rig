import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MAIN = join(import.meta.dir, "..", "..", "..", "src", "main.ts");

/** `rig` as first started (no RIG_SUPERVISED), with a minimal env and a temp HOME and RIG_HOME. */
function run(claude: string, home: string) {
  return Bun.spawnSync([process.execPath, MAIN], {
    env: { PATH: process.env.PATH, HOME: home, RIG_HOME: home, CLAUDE_CODE_EXECUTABLE: claude },
    cwd: home,
    stdin: "ignore",
  });
}

describe("rig preflight (command line)", () => {
  test("a Claude Code that does not run stops Rig before any TUI", () => {
    const home = mkdtempSync(join(tmpdir(), "rig-preflight-"));
    const result = run("/nonexistent/claude", home);
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe("");
    expect(result.stderr.toString()).toBe(
      [
        "Rig found Claude Code at /nonexistent/claude, but could not read its version.",
        "Rig needs Claude Code 2.1.328 or newer.",
        "Check that /nonexistent/claude --version works. To update it, run: /nonexistent/claude update",
        "",
      ].join("\n"),
    );
  });

  test("a Claude Code that is too old stops Rig with the update command", () => {
    const home = mkdtempSync(join(tmpdir(), "rig-preflight-"));
    const stub = join(home, "claude");
    writeFileSync(stub, '#!/bin/sh\necho "2.1.300 (Claude Code)"\n');
    chmodSync(stub, 0o755);
    const result = run(stub, home);
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe("");
    expect(result.stderr.toString()).toBe(
      [
        // The stub sits in the temp HOME, so its path is named from `~`; the command keeps it whole.
        "Rig found Claude Code 2.1.300 at ~/claude.",
        "Rig needs Claude Code 2.1.328 or newer.",
        `To update it, run: ${stub} update`,
        "",
      ].join("\n"),
    );
  });
});
