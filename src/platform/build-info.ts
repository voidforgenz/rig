/** What the HUD shows beside Rig's version: its own commit and the Claude Code in use. */

import { parseClaudeVersion } from "./claude-bin.ts";
import type { ClaudeRun, GitRun } from "./run.ts";

export interface BuildCommit {
  hash: string;
  /** The commit's date, `YYYY-MM-DD`. */
  date: string;
}

export interface BuildInfo {
  commit?: BuildCommit | undefined;
  /** Claude Code's version, `2.1.354`. */
  claude?: string | undefined;
}

/** The commit a binary was built from (scripts/build.ts); undefined from source. */
export const BUILT_COMMIT: BuildCommit | undefined =
  typeof RIG_COMMIT === "undefined" ? undefined : RIG_COMMIT;

/** What `rig --version` prints. */
export function versionLine(version: string, commit: BuildCommit | undefined): string {
  return `rig ${version}${commit ? ` (${commit.hash} ${commit.date})` : ""}`;
}

/** The commit checked out in Rig's source; undefined without git or a repo. */
export async function readCommit(git: GitRun): Promise<BuildCommit | undefined> {
  try {
    const out = await git(["log", "-1", "--format=%h %cs"]);
    const match = /^([0-9a-f]+) (\d{4}-\d{2}-\d{2})$/.exec(out.stdout.trim());
    return out.code === 0 && match?.[1] && match[2]
      ? { hash: match[1], date: match[2] }
      : undefined;
  } catch {
    return undefined; // no git on this machine
  }
}

export async function readClaudeVersion(run: ClaudeRun): Promise<string | undefined> {
  try {
    const out = await run(["--version"]);
    return out.exitCode === 0 ? parseClaudeVersion(out.stdout) : undefined;
  } catch {
    return undefined;
  }
}
