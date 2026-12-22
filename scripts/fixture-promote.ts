#!/usr/bin/env bun
/**
 * Promote recorded fixtures from ~/.rig/fixtures/ into test/fixtures/.
 * Usage: bun run fixture:promote <name...> | --all  [--yes]
 * Each target file is replaced, not merged. Prints the diff and writes only on confirmation.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { scrubFixture } from "./fixture-scrub.ts";

const home = homedir();
const sourceDir = join(home, ".rig", "fixtures");
const targetDir = join(import.meta.dir, "..", "test", "fixtures");
const args = process.argv.slice(2);
const yes = args.includes("--yes");

const names = args.includes("--all")
  ? readdirSync(sourceDir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => basename(f, ".jsonl"))
  : args.filter((a) => !a.startsWith("--"));

if (names.length === 0) {
  console.error("usage: bun run fixture:promote <name...> | --all  [--yes]");
  process.exit(1);
}

const scratch = mkdtempSync(join(tmpdir(), "rig-fixture-"));
const pending: Array<{ target: string; text: string }> = [];

for (const name of names) {
  const source = join(sourceDir, `${name}.jsonl`);
  const target = join(targetDir, `${name}.jsonl`);
  const result = scrubFixture(readFileSync(source, "utf8"), {
    home,
    sampleProject: join(home, ".rig", "sample-project"),
  });
  const candidate = join(scratch, `${name}.jsonl`);
  writeFileSync(candidate, result.text);

  const old = existsSync(target) ? target : "/dev/null";
  const diff = Bun.spawnSync(["diff", "-u", old, candidate]).stdout.toString();
  console.log(`\n== ${name}: ${result.masked} masked, ${result.dropped} stderr records dropped`);
  console.log(diff === "" ? "(no change)" : diff);
  if (diff !== "") pending.push({ target, text: result.text });
}

if (pending.length === 0) process.exit(0);

let confirmed = yes;
if (!confirmed) {
  process.stdout.write(`\nWrite ${pending.length} fixture file(s) to ${targetDir}? [y/N] `);
  for await (const chunk of console) {
    confirmed = chunk.trim().toLowerCase() === "y";
    break;
  }
}

if (!confirmed) {
  console.log("Nothing written.");
  process.exit(0);
}
for (const { target, text } of pending) writeFileSync(target, text);
console.log(`Wrote ${pending.length} file(s).`);
