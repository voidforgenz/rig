/**
 * Cuts a release on main: works the version out from the commits since the last tag, runs the
 * gates, writes package.json and CHANGELOG.md, commits and tags. It never pushes.
 * `bun run release --dry-run` prints the version and the changelog entry and changes nothing.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { UPDATE_KEY } from "../src/update/key.ts";
import {
  addToChangelog,
  changelogEntry,
  LOG_FORMAT,
  parseLog,
  planRelease,
  withVersion,
} from "./release-lib.ts";

const root = join(import.meta.dir, "..");
const packageFile = join(root, "package.json");
const changelogFile = join(root, "CHANGELOG.md");

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function git(...args: string[]): string {
  const out = Bun.spawnSync(["git", ...args], { cwd: root });
  if (out.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${out.stderr.toString().trim()}`);
  return out.stdout.toString().trim();
}

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const unknown = args.find((a) => a !== "--dry-run");
if (unknown) fail(`Unknown option "${unknown}". The only one is --dry-run.`);

try {
  if (!dryRun) {
    const branch = git("branch", "--show-current");
    if (branch !== "main") fail(`Releases are cut on main; this is ${branch || "no branch"}.`);
    if (git("status", "--porcelain", "--untracked-files=no")) {
      fail("There are uncommitted changes. Commit them first.");
    }
    if (!UPDATE_KEY) {
      fail("There is no update key, so this version could never be updated: bun run update:key.");
    }
  }

  // Newest first; only tags that main contains.
  const lastTag = git("tag", "--merged", "HEAD", "--sort=-v:refname", "--list", "v[0-9]*")
    .split("\n")
    .find(Boolean);
  const range = lastTag ? [`${lastTag}..HEAD`] : [];
  const commits = parseLog(git("log", `--format=${LOG_FORMAT}`, ...range));
  const packageText = readFileSync(packageFile, "utf8");
  const version = planRelease({ lastTag, current: JSON.parse(packageText).version, commits });
  if (!version) {
    console.log(`Nothing to release: no feat, fix, perf or breaking commit since ${lastTag}.`);
    process.exit(0);
  }
  const date = new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD, local time
  const entry = changelogEntry({ version, date, first: !lastTag, commits });
  console.log(`${lastTag ?? "no tag yet"} -> v${version}\n\n${entry}`);
  if (dryRun) process.exit(0);

  const oldChangelog = existsSync(changelogFile) ? readFileSync(changelogFile, "utf8") : undefined;
  const restore = () => {
    writeFileSync(packageFile, packageText);
    if (oldChangelog === undefined) rmSync(changelogFile, { force: true });
    else writeFileSync(changelogFile, oldChangelog);
  };
  writeFileSync(packageFile, withVersion(packageText, version));
  writeFileSync(changelogFile, addToChangelog(oldChangelog, entry));
  process.on("SIGINT", () => {
    restore();
    process.exit(130);
  });

  for (const gate of ["leak:check", "test", "typecheck", "lint"]) {
    const run = Bun.spawnSync([process.execPath, "run", gate], {
      cwd: root,
      stdout: "inherit",
      stderr: "inherit",
    });
    if (run.exitCode !== 0) {
      restore();
      fail(`\`bun run ${gate}\` failed. Nothing was released.`);
    }
  }

  git("add", "--", packageFile, changelogFile);
  git("commit", "-m", `chore(release): v${version}`);
  git("tag", "-a", `v${version}`, "-m", `Rig v${version}`);
  console.log(`\nReleased v${version}. To publish it: git push --follow-tags`);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
