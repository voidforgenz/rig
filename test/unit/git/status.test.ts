import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createGitWatch,
  gitRoot,
  gitRunner,
  mainWorktree,
  parseNumstat,
  parsePorcelain,
  readBranch,
  readGitStatus,
} from "../../../src/git/status.ts";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

describe("parsePorcelain", () => {
  test("branch, upstream counts and one entry per changed path", () => {
    const out = [
      "# branch.oid 1234567890abcdef",
      "# branch.head main",
      "# branch.upstream origin/main",
      "# branch.ab +2 -1",
      "1 .M N... 100644 100644 100644 aaa bbb src/a.ts",
      "2 R. N... 100644 100644 100644 aaa bbb R100 src/new.ts\tsrc/old.ts",
      "u UU N... 100644 100644 100644 100644 aaa bbb ccc src/c.ts",
      "? notes.md",
      "! ignored.log",
      "",
    ].join("\n");
    expect(parsePorcelain(out)).toEqual({
      branch: "main",
      detached: false,
      initial: false,
      ahead: 2,
      behind: 1,
      files: 4,
    });
  });

  test("detached HEAD shows the short commit; no upstream leaves the counts out", () => {
    const out = "# branch.oid 1234567890abcdef\n# branch.head (detached)\n";
    expect(parsePorcelain(out)).toEqual({
      branch: "1234567",
      detached: true,
      initial: false,
      files: 0,
    });
  });

  test("a repo with no commits yet is marked initial", () => {
    const out = "# branch.oid (initial)\n# branch.head main\n? a.txt\n";
    expect(parsePorcelain(out)).toMatchObject({ branch: "main", initial: true, files: 1 });
  });
});

test("parseNumstat sums lines and skips binary files", () => {
  expect(parseNumstat("10\t2\tsrc/a.ts\n-\t-\timg.png\n3\t0\tsrc/b.ts\n")).toEqual({
    added: 13,
    deleted: 2,
  });
  expect(parseNumstat("")).toEqual({ added: 0, deleted: 0 });
});

describe("readGitStatus", () => {
  const git = async (cwd: string, ...args: string[]) => {
    const p = Bun.spawn(["git", "-C", cwd, ...args], { stdout: "ignore", stderr: "ignore" });
    expect(await p.exited).toBe(0);
  };
  const tempDir = () => {
    const dir = mkdtempSync(join(tmpdir(), "rig-git-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  };

  test("a real repo: branch, changed files and the diff against HEAD", async () => {
    const dir = tempDir();
    await git(dir, "init", "-q", "-b", "main");
    writeFileSync(join(dir, "a.txt"), "one\ntwo\n");
    await git(dir, "add", ".");
    await git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
    writeFileSync(join(dir, "a.txt"), "one\nthree\nfour\n");
    writeFileSync(join(dir, "new.txt"), "x\n");
    expect(await readGitStatus(gitRunner(dir))).toEqual({
      branch: "main",
      detached: false,
      files: 2,
      added: 2,
      deleted: 1,
    });
  });

  test("outside a repo there is no status", async () => {
    expect(await readGitStatus(gitRunner(tempDir()))).toBeUndefined();
  });

  test("no git binary means no status, not a crash", async () => {
    const missing = async () => {
      throw new Error("ENOENT");
    };
    expect(await readGitStatus(missing)).toBeUndefined();
  });

  test("a repo with no commits skips the diff", async () => {
    const calls: string[][] = [];
    const run = async (args: string[]) => {
      calls.push(args);
      return { code: 0, stdout: "# branch.oid (initial)\n# branch.head main\n? a\n" };
    };
    expect(await readGitStatus(run)).toEqual({
      branch: "main",
      detached: false,
      files: 1,
      added: 0,
      deleted: 0,
    });
    expect(calls).toHaveLength(1);
  });
});

describe("readBranch", () => {
  const ok = (stdout: string) => ({ code: 0, stdout });

  test("only asks rev-parse for the branch: no status, no diff", async () => {
    const calls: string[][] = [];
    const run = async (args: string[]) => {
      calls.push(args);
      return ok("feat/x\n");
    };
    expect(await readBranch(run)).toBe("feat/x");
    expect(calls).toEqual([["rev-parse", "--abbrev-ref", "HEAD"]]);
  });

  test("detached HEAD gives the short commit, as the status line does", async () => {
    const run = async (args: string[]) =>
      args.includes("--abbrev-ref") ? ok("HEAD\n") : ok("1234567890abcdef\n");
    expect(await readBranch(run)).toBe("1234567");
  });

  test("outside a repo, or without git, there is none", async () => {
    expect(await readBranch(async () => ({ code: 128, stdout: "" }))).toBeUndefined();
    expect(
      await readBranch(async () => {
        throw new Error("ENOENT");
      }),
    ).toBeUndefined();
  });

  test("a real repo", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rig-branch-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const git = async (...args: string[]) => {
      const p = Bun.spawn(["git", "-C", dir, ...args], { stdout: "ignore", stderr: "ignore" });
      expect(await p.exited).toBe(0);
    };
    await git("init", "-q", "-b", "trunk-x");
    await git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "i",
    );
    expect(await readBranch(gitRunner(dir))).toBe("trunk-x");
  });
});

describe("gitRoot", () => {
  test("a subfolder of a repo gives the repo's top level", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "rig-root-")));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const p = Bun.spawn(["git", "-C", dir, "init", "-q"], { stdout: "ignore" });
    expect(await p.exited).toBe(0);
    mkdirSync(join(dir, "code"));
    expect(await gitRoot(gitRunner(join(dir, "code")))).toBe(dir);
  });

  test("outside a repo, or without git, there is none", async () => {
    expect(await gitRoot(async () => ({ code: 128, stdout: "" }))).toBeUndefined();
    expect(
      await gitRoot(async () => {
        throw new Error("ENOENT");
      }),
    ).toBeUndefined();
  });

  test("trims the trailing newline", async () => {
    expect(await gitRoot(async () => ({ code: 0, stdout: "/a/b\n" }))).toBe("/a/b");
  });
});

describe("createGitWatch", () => {
  const status = (files: number) => ({
    branch: "main",
    detached: false,
    files,
    added: 0,
    deleted: 0,
  });

  test("reads at start and reports only changes", async () => {
    const seen: unknown[] = [];
    let files = 1;
    const watch = createGitWatch({
      read: async () => status(files),
      onChange: (s) => seen.push(s),
      intervalMs: 0,
    });
    cleanups.push(watch.stop);
    await watch.refresh();
    await watch.refresh();
    files = 2;
    await watch.refresh();
    expect(seen).toEqual([status(1), status(2)]);
  });

  test("refreshes asked for during a read collapse into one more read", async () => {
    let reads = 0;
    let release = () => {};
    const watch = createGitWatch({
      read: () => {
        reads++;
        return new Promise((resolve) => {
          release = () => resolve(status(reads));
        });
      },
      onChange: () => {},
      intervalMs: 0,
    });
    cleanups.push(watch.stop);
    const first = watch.refresh();
    void watch.refresh();
    void watch.refresh();
    release();
    await first;
    await Bun.sleep(1);
    release();
    await Bun.sleep(1);
    expect(reads).toBe(2);
  });
});

test("the main worktree is where the shared .git folder is; anything else keeps the root", async () => {
  const run =
    (stdout: string, code = 0) =>
    async () => ({ code, stdout });
  expect(await mainWorktree(run("/repo/.git\n"), "/repo-feature")).toBe("/repo");
  expect(await mainWorktree(run("/repo/.git/modules/lib\n"), "/repo/lib")).toBe("/repo/lib");
  expect(await mainWorktree(run("", 128), "/plain")).toBe("/plain");
});
