/** What `bun run release` decides: the next version from the commits, and the changelog text. */

export interface Commit {
  hash: string;
  subject: string;
  body: string;
}

export type Bump = "major" | "minor" | "patch";

/** `git log --format`: fields end with 0x1f and commits with 0x1e, as a body has many lines. */
export const LOG_FORMAT = "%h%x1f%s%x1f%b%x1e";

export function parseLog(log: string): Commit[] {
  return log
    .split("\x1e")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [hash = "", subject = "", body = ""] = entry.split("\x1f");
      return { hash, subject, body: body.trim() };
    });
}

/** `feat(hud)!: text` in parts; undefined when the subject has no `type:`. */
function parts(commit: Commit) {
  const match = /^([a-z]+)(?:\(([^)]*)\))?(!)?: (.+)$/.exec(commit.subject);
  if (!match) return undefined;
  const [, type, scope, bang, text] = match;
  const breaking = Boolean(bang) || /^BREAKING[ -]CHANGE: /m.test(commit.body);
  return { type, breaking, text: scope ? `${scope}: ${text}` : text };
}

/** Breaking = major, `feat` = minor, `fix` and `perf` = patch; the other types need no release. */
export function bumpFor(commits: Commit[]): Bump | undefined {
  const all = commits.map(parts);
  if (all.some((c) => c?.breaking)) return "major";
  if (all.some((c) => c?.type === "feat")) return "minor";
  if (all.some((c) => c?.type === "fix" || c?.type === "perf")) return "patch";
  return undefined;
}

export function nextVersion(version: string, bump: Bump): string {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw new Error(`"${version}" is not a version like 1.2.3`);
  const [major, minor, patch] = match.slice(1).map(Number) as [number, number, number];
  if (bump === "major") return `${major + 1}.0.0`;
  return bump === "minor" ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
}

/** The version to release, or undefined for nothing to release. */
export function planRelease(opts: {
  /** Undefined before the first release, which takes package.json's version as it is. */
  lastTag: string | undefined;
  current: string;
  commits: Commit[];
}): string | undefined {
  if (!opts.lastTag) return opts.current;
  if (opts.lastTag !== `v${opts.current}`) {
    throw new Error(`package.json says ${opts.current} but the last tag is ${opts.lastTag}`);
  }
  const bump = bumpFor(opts.commits);
  return bump && nextVersion(opts.current, bump);
}

export function changelogEntry(opts: {
  version: string;
  date: string;
  first: boolean;
  commits: Commit[];
}): string {
  const heading = `## v${opts.version} (${opts.date})\n`;
  if (opts.first) return `${heading}\nThe first versioned release.\n`;
  const groups: Record<string, string[]> = { Breaking: [], Added: [], Fixed: [] };
  for (const commit of opts.commits) {
    const c = parts(commit);
    if (!c) continue;
    const fixed = c.type === "fix" || c.type === "perf";
    const group = c.breaking ? "Breaking" : c.type === "feat" ? "Added" : fixed ? "Fixed" : "";
    groups[group]?.push(`- ${c.text} (${commit.hash})`);
  }
  const sections = Object.entries(groups)
    .filter(([, lines]) => lines.length > 0)
    .map(([name, lines]) => `\n### ${name}\n\n${lines.join("\n")}\n`);
  return heading + sections.join("");
}

const TITLE = "# Changelog\n";

export function addToChangelog(existing: string | undefined, entry: string): string {
  const older = existing?.startsWith(TITLE) ? existing.slice(TITLE.length) : (existing ?? "");
  return `${TITLE}\n${entry}${older}`;
}

/** package.json's text with its own version replaced, its formatting kept. */
export function withVersion(packageJson: string, version: string): string {
  const line = /^( {2}"version": )"[^"]*"/m;
  if (!line.test(packageJson)) throw new Error("no version in package.json");
  return packageJson.replace(line, `$1"${version}"`);
}
