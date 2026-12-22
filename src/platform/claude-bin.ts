/**
 * Finds the user's Claude Code for the adapter (`CLAUDE_CODE_EXECUTABLE`). Adapter 0.116 sends MCP
 * servers and settings over stdin, which needs Claude Code 2.1.328 or newer (its `claude-cli.js`).
 * Order: `CLAUDE_CODE_EXECUTABLE`, then `[claude] path` in config.toml, then `claude` on PATH. The
 * first place that names a binary is the one checked; a broken one does not fall through.
 */
import { tildeHome } from "./paths.ts";

export const MIN_CLAUDE_VERSION = "2.1.328";

export interface ClaudeLookup {
  platform?: NodeJS.Platform;
  env: Record<string, string | undefined>;
  /** The user's home folder: the messages write a path under it from `~`. */
  home?: string;
  /** `[claude] path` from the global config. */
  configured?: string;
  /** The global config file, as the messages name it. */
  configFile: string;
  which(cmd: string): string | null;
  run(cmd: string, args: string[]): { exitCode: number; stdout: string };
}

export type ClaudeFound =
  { ok: true; path: string; version: string } | { ok: false; message: string };

export function findClaude(d: ClaudeLookup): ClaudeFound {
  const need = `Rig needs Claude Code ${MIN_CLAUDE_VERSION} or newer.`;
  const platform = d.platform ?? process.platform;
  const shown = (p: string) => tildeHome(p, d.home, platform);
  const configFile = shown(d.configFile);
  const path =
    d.env.CLAUDE_CODE_EXECUTABLE ||
    d.configured ||
    d.which(platform === "win32" ? "claude.exe" : "claude");
  if (!path) {
    return {
      ok: false,
      message: [
        "Rig could not find Claude Code.",
        `It looked in CLAUDE_CODE_EXECUTABLE, in [claude] path in ${configFile}, and for claude on PATH.`,
        need,
        `Install Claude Code, or set [claude] path in ${configFile} to the claude executable. CLAUDE_CODE_EXECUTABLE works too.`,
      ].join("\n"),
    };
  }
  const named = shown(path);
  // The command keeps the full path: `~` does not expand in cmd.exe.
  const update = `To update it, run: ${path} update`;
  const result = d.run(path, ["--version"]);
  const version = result.exitCode === 0 ? parseClaudeVersion(result.stdout) : undefined;
  if (!version) {
    return {
      ok: false,
      message: [
        `Rig found Claude Code at ${named}, but could not read its version.`,
        need,
        `Check that ${named} --version works. ${update}`,
      ].join("\n"),
    };
  }
  if (!versionAtLeast(version, MIN_CLAUDE_VERSION)) {
    return {
      ok: false,
      message: [`Rig found Claude Code ${version} at ${named}.`, need, update].join("\n"),
    };
  }
  return { ok: true, path, version };
}

/**
 * The supervisor always looks Claude Code up. A child looks it up too when its supervisor passed no
 * path: one started before the lookup existed survives every /reload, and without the path the
 * adapter quietly falls back to the SDK's bundled, older Claude Code.
 */
export function needsClaudeLookup(env: Record<string, string | undefined>): boolean {
  return env.RIG_SUPERVISED !== "1" || !env.CLAUDE_CODE_EXECUTABLE;
}

/** `2.1.337 (Claude Code)` -> `2.1.337`: the first x.y.z in the output. */
export function parseClaudeVersion(text: string): string | undefined {
  return /\d+\.\d+\.\d+/.exec(text)?.[0];
}

export function versionAtLeast(version: string, min: string): boolean {
  const a = version.split(".").map(Number);
  const b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

/** The real `which` and `run`, for main.ts. */
export const systemWhich = (cmd: string, env: Record<string, string | undefined>) =>
  Bun.which(cmd, { PATH: env.PATH ?? "" });

export function systemRun(cmd: string, args: string[]): { exitCode: number; stdout: string } {
  try {
    const result = Bun.spawnSync([cmd, ...args], {
      stdout: "pipe",
      stderr: "ignore",
      timeout: 10_000,
    });
    return { exitCode: result.exitCode ?? 1, stdout: result.stdout.toString() };
  } catch {
    return { exitCode: 1, stdout: "" }; // not there, or not runnable
  }
}
