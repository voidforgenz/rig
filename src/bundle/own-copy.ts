/**
 * Claude Code runs the user's own skill when it has the same name as one in Rig's bundle. Rig lets
 * that stand and says so when the two differ, so a stale own copy is noticed. Read-only: nothing is
 * written to the user's Claude config.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { nodePath, tildeHome } from "../platform/paths.ts";

/** Claude Code's config folder: `CLAUDE_CONFIG_DIR` when set, else `<home>/.claude`. */
export function claudeConfigDir(
  env: Record<string, string | undefined>,
  home: string = homedir(),
): string {
  return env.CLAUDE_CONFIG_DIR || join(home, ".claude");
}

/** Every file under `dir` (symlinks followed) by posix relative path, with its bytes. */
function readTree(dir: string, prefix = "", out = new Map<string, Buffer>()): Map<string, Buffer> {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    if (statSync(full).isDirectory()) readTree(full, rel, out);
    else out.set(rel, readFileSync(full));
  }
  return out;
}

function sameTree(a: string, b: string): boolean {
  const left = readTree(a);
  const right = readTree(b);
  if (left.size !== right.size) return false;
  for (const [rel, bytes] of left) {
    const other = right.get(rel);
    if (!other || !bytes.equals(other)) return false;
  }
  return true;
}

export function ownCopyNotices(opts: {
  configDir: string;
  bundleDir: string;
  /** For the `~` in the shown path; tests pass one. */
  home?: string;
  platform?: NodeJS.Platform;
}): string[] {
  const { configDir, bundleDir, home = homedir(), platform = process.platform } = opts;
  const notices: string[] = [];
  let names: string[];
  try {
    names = readdirSync(join(bundleDir, "skills"), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
  for (const name of names) {
    try {
      const own = join(configDir, "skills", name);
      if (!statSync(own).isDirectory()) continue;
      if (sameTree(own, join(bundleDir, "skills", name))) continue;
      const shown = nodePath(platform).join(tildeHome(configDir, home, platform), "skills", name);
      notices.push(`Your own /${name} in ${shown} is used, not Rig's bundled one: they differ.`);
    } catch {
      // Missing or unreadable: no notice.
    }
  }
  return notices;
}
