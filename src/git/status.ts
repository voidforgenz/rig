import type { GitRun } from "../platform/run.ts";
/**
 * The git line above the input: branch, ahead/behind its upstream,
 * changed files and lines added/deleted against HEAD. Read in the background, never blocking input.
 */

export interface GitStatus {
  /** The branch, or the short commit when detached. */
  branch: string;
  detached: boolean;
  /** Only when the branch has an upstream. */
  ahead?: number;
  behind?: number;
  /** Changed paths, untracked included. */
  files: number;
  /** `git diff HEAD` (staged and unstaged); untracked files add no lines. */
  added: number;
  deleted: number;
}

type Porcelain = Omit<GitStatus, "added" | "deleted"> & { initial: boolean };

/** `git status --porcelain=v2 --branch`. */
export function parsePorcelain(out: string): Porcelain {
  let oid = "";
  let head = "";
  let ab: [number, number] | undefined;
  let files = 0;
  for (const line of out.split("\n")) {
    if (line.startsWith("# branch.oid ")) oid = line.slice(13);
    else if (line.startsWith("# branch.head ")) head = line.slice(14);
    else if (line.startsWith("# branch.ab ")) {
      const m = /^\+(\d+) -(\d+)$/.exec(line.slice(12));
      if (m) ab = [Number(m[1]), Number(m[2])];
    } else if (/^[12u?] /.test(line)) files++;
  }
  const detached = head === "(detached)";
  return {
    branch: detached ? oid.slice(0, 7) : head,
    detached,
    initial: oid === "(initial)",
    ...(ab ? { ahead: ab[0], behind: ab[1] } : {}),
    files,
  };
}

/** `git diff --numstat`; binary files (`-`) add nothing. */
export function parseNumstat(out: string): { added: number; deleted: number } {
  let added = 0;
  let deleted = 0;
  for (const line of out.split("\n")) {
    const [a, d] = line.split("\t");
    if (a && d && a !== "-") {
      added += Number(a);
      deleted += Number(d);
    }
  }
  return { added, deleted };
}

/**
 * Runs git in `cwd`. `--no-optional-locks` keeps Rig's polling from taking `index.lock` while
 * Claude runs git in the same repo (git-status(1), "Background refresh").
 */
export function gitRunner(cwd: string): GitRun {
  return async (args) => {
    const p = Bun.spawn(["git", "--no-optional-locks", "-C", cwd, ...args], {
      stdout: "pipe",
      stderr: "ignore",
      stdin: "ignore",
    });
    const [stdout, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    return { code, stdout };
  };
}

/** The repo's top level (notes are keyed by it); undefined outside a repo or without git. */
export async function gitRoot(run: GitRun): Promise<string | undefined> {
  try {
    const out = await run(["rev-parse", "--show-toplevel"]);
    return out.code === 0 ? out.stdout.trim() || undefined : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The main worktree, which Claude Code keys a repository's memory by; `root` when git gives no plain
 * answer (a submodule, a bare repository).
 */
export async function mainWorktree(run: GitRun, root: string): Promise<string> {
  try {
    const out = await run(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const dir = /^(.+)[\\/]\.git$/.exec(out.stdout.trim())?.[1];
    return out.code === 0 && dir ? dir : root;
  } catch {
    return root;
  }
}

/**
 * The branch alone, cheap enough to await before the first frame: `rev-parse --abbrev-ref HEAD`,
 * or the short commit when detached. Undefined outside a repo, before the first commit, or without git.
 */
export async function readBranch(run: GitRun): Promise<string | undefined> {
  try {
    const head = await run(["rev-parse", "--abbrev-ref", "HEAD"]);
    const branch = head.code === 0 ? head.stdout.trim() : "";
    if (branch !== "HEAD") return branch || undefined;
    const oid = await run(["rev-parse", "HEAD"]);
    return oid.code === 0 ? oid.stdout.trim().slice(0, 7) || undefined : undefined;
  } catch {
    return undefined;
  }
}

/** Undefined outside a repo, or when git can't run. */
export async function readGitStatus(run: GitRun): Promise<GitStatus | undefined> {
  try {
    const status = await run(["status", "--porcelain=v2", "--branch"]);
    if (status.code !== 0) return undefined;
    const { initial, ...rest } = parsePorcelain(status.stdout);
    // No commit yet: there is no HEAD to diff against.
    const diff = initial ? undefined : await run(["diff", "--numstat", "HEAD"]);
    const lines = diff?.code === 0 ? parseNumstat(diff.stdout) : { added: 0, deleted: 0 };
    return { ...rest, ...lines };
  } catch {
    return undefined;
  }
}

export interface GitWatch {
  /** Reads now, or once more after the read in flight; resolves when that read is done. */
  refresh(): Promise<void>;
  stop(): void;
}

/**
 * Re-reads on `refresh()` (turn ends, finished tool calls) and every `intervalMs` (edits made
 * outside Rig); `onChange` hears only real changes. `intervalMs` 0 turns polling off.
 */
export function createGitWatch(opts: {
  read(): Promise<GitStatus | undefined>;
  onChange(status: GitStatus | undefined): void;
  intervalMs: number;
}): GitWatch {
  let last = "";
  let running: Promise<void> | undefined;
  let again = false;
  const readOnce = async () => {
    const status = await opts.read();
    const key = JSON.stringify(status ?? null);
    if (key !== last) {
      last = key;
      opts.onChange(status);
    }
  };
  const refresh = (): Promise<void> => {
    if (running) {
      again = true;
      return running;
    }
    running = readOnce().finally(() => {
      running = undefined;
      if (again) {
        again = false;
        void refresh();
      }
    });
    return running;
  };
  const timer =
    opts.intervalMs > 0 ? setInterval(() => void refresh(), opts.intervalMs) : undefined;
  timer?.unref?.();
  return { refresh, stop: () => clearInterval(timer) };
}
