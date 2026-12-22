/** What smoke-binary.ts may treat as its own in folders it shares with the developer. */

/** `--no-turn`: every check but the real (paid) Claude turn. */
export function parseSmokeArgs(args: string[]): { turn: boolean } {
  for (const arg of args) {
    if (arg !== "--no-turn") {
      throw new Error(`Unknown argument "${arg}". Usage: bun run smoke:binary [--no-turn]`);
    }
  }
  return { turn: !args.includes("--no-turn") };
}

/** Log files in ~/.rig/logs that appeared during the run and are named with one of its pids. */
export function newRunLogs(before: Set<string>, now: string[], pids: number[]): string[] {
  return now.filter((name) => !before.has(name) && pids.some((p) => name.endsWith(`-${p}.log`)));
}

/**
 * The ~/.claude/projects folder name Claude Code uses for a working path: every character that is
 * not a letter or digit becomes a dash (as observed for the smoke's temp paths).
 */
export function claudeProjectName(path: string): string {
  return path.replace(/[^a-zA-Z0-9]/g, "-");
}

/** Folders that appeared during the run for `tmp` itself or a path below it. */
export function claudeProjectDirs(before: Set<string>, now: string[], tmp: string): string[] {
  const own = claudeProjectName(tmp);
  return now.filter((name) => !before.has(name) && (name === own || name.startsWith(`${own}-`)));
}

/** `codesign -dv` output (stderr): the code is signed with the hardened runtime. */
export function hardenedRuntime(display: string): boolean {
  return /^CodeDirectory .*flags=0x[0-9a-f]+\([^)]*\bruntime\b/m.test(display);
}

/** `codesign -dv` output (stderr): the team id, undefined for ad-hoc or unsigned code. */
export function teamIdentifier(display: string): string | undefined {
  const id = display.match(/^TeamIdentifier=(.+)$/m)?.[1];
  return id && id !== "not set" ? id : undefined;
}
