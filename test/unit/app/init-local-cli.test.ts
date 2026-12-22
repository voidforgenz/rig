import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VERSION } from "../../../src/platform/version.ts";

const MAIN = join(import.meta.dir, "..", "..", "..", "src", "main.ts");

function run(home: string) {
  return Bun.spawnSync([process.execPath, MAIN, "init-local"], {
    env: { ...process.env, RIG_HOME: home },
    cwd: home,
  });
}

test("rig --version prints the version alone, with no Claude Code to be found", () => {
  const main = join(import.meta.dir, "..", "..", "..", "src", "main.ts");
  for (const flag of ["--version", "-v"]) {
    const env = { RIG_HOME: tmpdir(), HOME: tmpdir(), PATH: "" };
    const result = Bun.spawnSync([process.execPath, main, flag], { env, timeout: 20_000 });
    expect(result.stdout.toString()).toBe(`rig ${VERSION}\n`);
    expect(result.exitCode).toBe(0);
  }
});

test.skipIf(process.platform === "darwin")("off a Mac, rig init-local exits 1 and says why", () => {
  const home = mkdtempSync(join(tmpdir(), "rig-cli-"));
  const result = run(home);
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain("only available on a Mac");
  expect(existsSync(join(home, "local-claude"))).toBe(false);
});

describe.skipIf(process.platform !== "darwin")("rig init-local (command line)", () => {
  test("scaffolds, exits 0, and starts no TUI", () => {
    const home = mkdtempSync(join(tmpdir(), "rig-cli-"));
    const result = run(home);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain("local-claude");
    expect(existsSync(join(home, "local-claude", "CLAUDE.md"))).toBe(true);
  });

  test("refuses to overwrite: exits 1, says so on stderr, keeps the edit", () => {
    const home = mkdtempSync(join(tmpdir(), "rig-cli-"));
    expect(run(home).exitCode).toBe(0);
    const rules = join(home, "local-claude", "CLAUDE.md");
    writeFileSync(rules, "my edit");
    const result = run(home);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("already exists");
    expect(readFileSync(rules, "utf8")).toBe("my edit");
  });
});
