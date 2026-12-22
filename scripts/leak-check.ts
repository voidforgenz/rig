/**
 * Looks through every tracked file for the person running it: their git name and email, their home
 * folder, and each line of `~/.rig/private-words.txt` (client and project names). Exits 1 on a hit.
 * `bun run release` runs it before anything is tagged.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { findLeaks, nameWords } from "./leak-lib.ts";

const root = join(import.meta.dir, "..");

function git(...args: string[]): string {
  const out = Bun.spawnSync(["git", ...args], { cwd: root });
  return out.exitCode === 0 ? out.stdout.toString().trim() : "";
}

const wordsFile = join(homedir(), ".rig", "private-words.txt");
const listed = existsSync(wordsFile) ? readFileSync(wordsFile, "utf8").split(/\r?\n/) : [];
if (listed.length === 0) console.log(`No ${wordsFile}: looking for your name and home only.`);
const words = [
  ...listed.map((w) => w.trim()).filter(Boolean),
  ...nameWords(git("config", "user.name")),
  git("config", "user.email"),
  homedir(),
].filter(Boolean);

/** These two name the company on purpose, to test for it. */
const EXEMPT = ["scripts/leak-lib.ts", "test/unit/scripts/leak-lib.test.ts"];
const files = git("ls-files", "-z")
  .split("\0")
  .filter((f) => f && !EXEMPT.includes(f));
if (files.length === 0) {
  console.error("No tracked files found.");
  process.exit(1);
}
const hits = files.flatMap((file) => {
  const path = join(root, file);
  if (!existsSync(path)) return [];
  const inName = findLeaks(file, words).map((h) => `${file} (its name, ${h})`);
  return [...inName, ...findLeaks(readFileSync(path, "utf8"), words).map((h) => `${file}:${h}`)];
});
if (hits.length > 0) {
  console.error(`${hits.length} private words found:\n${hits.join("\n")}`);
  process.exit(1);
}
console.log(`No private words in ${files.length} files (${words.length} looked for).`);
