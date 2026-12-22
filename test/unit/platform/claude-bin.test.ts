import { describe, expect, test } from "bun:test";
import {
  type ClaudeLookup,
  findClaude,
  MIN_CLAUDE_VERSION,
  needsClaudeLookup,
  parseClaudeVersion,
  versionAtLeast,
} from "../../../src/platform/claude-bin.ts";

const CONFIG_FILE = "/home/d/.rig/config.toml";

describe("needsClaudeLookup", () => {
  test("the supervisor always looks Claude Code up", () => {
    expect(needsClaudeLookup({})).toBe(true);
    expect(needsClaudeLookup({ CLAUDE_CODE_EXECUTABLE: "/usr/bin/claude" })).toBe(true);
  });

  test("a child with the path from its supervisor skips the lookup", () => {
    expect(
      needsClaudeLookup({ RIG_SUPERVISED: "1", CLAUDE_CODE_EXECUTABLE: "/usr/bin/claude" }),
    ).toBe(false);
  });

  test("a child of a supervisor that predates the lookup looks it up itself", () => {
    // Otherwise the adapter falls back to the SDK's bundled, older Claude Code.
    expect(needsClaudeLookup({ RIG_SUPERVISED: "1" })).toBe(true);
    expect(needsClaudeLookup({ RIG_SUPERVISED: "1", CLAUDE_CODE_EXECUTABLE: "" })).toBe(true);
  });
});

/** A lookup where `claude` on PATH is /usr/bin/claude and every binary reports `version`. */
function lookup(over: Partial<ClaudeLookup> = {}, version = "2.1.337 (Claude Code)") {
  const ran: string[][] = [];
  const looked: string[] = [];
  const deps: ClaudeLookup = {
    platform: "darwin",
    env: {},
    home: "/home/d",
    configFile: CONFIG_FILE,
    which: (cmd) => {
      looked.push(cmd);
      return cmd === "claude" ? "/usr/bin/claude" : null;
    },
    run: (cmd, args) => {
      ran.push([cmd, ...args]);
      return { exitCode: 0, stdout: `${version}\n` };
    },
    ...over,
  };
  return { deps, ran, looked };
}

describe("findClaude: lookup order", () => {
  test("CLAUDE_CODE_EXECUTABLE comes first", () => {
    const { deps, ran } = lookup({
      env: { CLAUDE_CODE_EXECUTABLE: "/env/claude" },
      configured: "/config/claude",
    });
    expect(findClaude(deps)).toEqual({ ok: true, path: "/env/claude", version: "2.1.337" });
    expect(ran).toEqual([["/env/claude", "--version"]]);
  });

  test("then [claude] path", () => {
    const { deps, looked } = lookup({ configured: "/config/claude" });
    expect(findClaude(deps)).toMatchObject({ ok: true, path: "/config/claude" });
    expect(looked).toEqual([]);
  });

  test("then claude on PATH", () => {
    const { deps } = lookup({ env: { CLAUDE_CODE_EXECUTABLE: "" } });
    expect(findClaude(deps)).toMatchObject({ ok: true, path: "/usr/bin/claude" });
  });

  test("Windows looks for claude.exe on PATH", () => {
    const { deps } = lookup({
      platform: "win32",
      which: (cmd) => (cmd === "claude.exe" ? "C:\\bin\\claude.exe" : null),
    });
    expect(findClaude(deps)).toMatchObject({ ok: true, path: "C:\\bin\\claude.exe" });
  });

  test("a named binary that fails does not fall through to the next place", () => {
    const { deps } = lookup({
      env: { CLAUDE_CODE_EXECUTABLE: "/env/claude" },
      run: () => ({ exitCode: 127, stdout: "" }),
    });
    expect(findClaude(deps)).toMatchObject({ ok: false });
  });
});

describe("claude --version", () => {
  test("reads the version out of the usual and odd output", () => {
    expect(parseClaudeVersion("2.1.337 (Claude Code)\n")).toBe("2.1.337");
    expect(parseClaudeVersion("Claude Code v2.1.400")).toBe("2.1.400");
    expect(parseClaudeVersion("2.1.340-beta.1 (Claude Code)")).toBe("2.1.340");
    expect(parseClaudeVersion("")).toBeUndefined();
    expect(parseClaudeVersion("Claude Code")).toBeUndefined();
    expect(parseClaudeVersion("2.1")).toBeUndefined();
  });

  test("compares part by part as numbers", () => {
    expect(versionAtLeast("2.1.328", MIN_CLAUDE_VERSION)).toBe(true);
    expect(versionAtLeast("2.1.337", MIN_CLAUDE_VERSION)).toBe(true);
    expect(versionAtLeast("2.2.0", MIN_CLAUDE_VERSION)).toBe(true);
    expect(versionAtLeast("10.0.0", MIN_CLAUDE_VERSION)).toBe(true);
    expect(versionAtLeast("2.1.327", MIN_CLAUDE_VERSION)).toBe(false);
    expect(versionAtLeast("2.1.99", MIN_CLAUDE_VERSION)).toBe(false);
    expect(versionAtLeast("1.9.999", MIN_CLAUDE_VERSION)).toBe(false);
  });

  test("the minimum is 2.1.328", () => {
    expect(MIN_CLAUDE_VERSION).toBe("2.1.328");
  });
});

describe("findClaude: messages", () => {
  test("not found names the three places and both settings", () => {
    const { deps } = lookup({ which: () => null });
    expect(findClaude(deps)).toEqual({
      ok: false,
      message: [
        "Rig could not find Claude Code.",
        "It looked in CLAUDE_CODE_EXECUTABLE, in [claude] path in ~/.rig/config.toml, and for claude on PATH.",
        "Rig needs Claude Code 2.1.328 or newer.",
        "Install Claude Code, or set [claude] path in ~/.rig/config.toml to the claude executable. CLAUDE_CODE_EXECUTABLE works too.",
      ].join("\n"),
    });
  });

  test("a binary under home is named from ~, and only in the message", () => {
    const path = "/home/d/.local/bin/claude";
    const { deps } = lookup({ configured: path }, "2.1.300 (Claude Code)");
    expect(findClaude(deps)).toEqual({
      ok: false,
      message: [
        "Rig found Claude Code 2.1.300 at ~/.local/bin/claude.",
        "Rig needs Claude Code 2.1.328 or newer.",
        // The one line to run keeps the full path: `~` does not expand in cmd.exe.
        "To update it, run: /home/d/.local/bin/claude update",
      ].join("\n"),
    });
    expect(findClaude(lookup({ configured: path }).deps)).toMatchObject({ ok: true, path });
    const unreadable = lookup({ configured: path, run: () => ({ exitCode: 1, stdout: "" }) });
    expect(findClaude(unreadable.deps)).toEqual({
      ok: false,
      message: [
        "Rig found Claude Code at ~/.local/bin/claude, but could not read its version.",
        "Rig needs Claude Code 2.1.328 or newer.",
        "Check that ~/.local/bin/claude --version works. To update it, run: /home/d/.local/bin/claude update",
      ].join("\n"),
    });
  });

  test("on Windows too", () => {
    const { deps } = lookup(
      {
        platform: "win32",
        home: "C:\\Users\\d",
        configured: "C:\\Users\\d\\AppData\\Roaming\\npm\\claude.cmd",
      },
      "2.1.300 (Claude Code)",
    );
    expect(findClaude(deps)).toMatchObject({
      ok: false,
      message: expect.stringContaining(
        "Rig found Claude Code 2.1.300 at ~\\AppData\\Roaming\\npm\\claude.cmd.",
      ),
    });
  });

  test("too old says what was found and the update command", () => {
    const { deps } = lookup({}, "2.1.312 (Claude Code)");
    expect(findClaude(deps)).toEqual({
      ok: false,
      message: [
        "Rig found Claude Code 2.1.312 at /usr/bin/claude.",
        "Rig needs Claude Code 2.1.328 or newer.",
        "To update it, run: /usr/bin/claude update",
      ].join("\n"),
    });
  });

  test("an unreadable version says so", () => {
    for (const run of [
      () => ({ exitCode: 0, stdout: "Claude Code\n" }),
      () => ({ exitCode: 1, stdout: "2.1.337 (Claude Code)" }),
    ]) {
      const { deps } = lookup({ configured: "/config/claude", run });
      expect(findClaude(deps)).toEqual({
        ok: false,
        message: [
          "Rig found Claude Code at /config/claude, but could not read its version.",
          "Rig needs Claude Code 2.1.328 or newer.",
          "Check that /config/claude --version works. To update it, run: /config/claude update",
        ].join("\n"),
      });
    }
  });
});
