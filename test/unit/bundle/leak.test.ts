import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { findLeaks } from "../../../scripts/leak-lib.ts";

const BUNDLE_DIR = join(import.meta.dir, "..", "..", "..", "bundled");

const PATTERNS: { label: string; re: RegExp }[] = [
  { label: "macOS home path", re: /\/Users\/[^/\s]+/ },
  { label: "Windows home path", re: /[A-Za-z]:\\Users\\/ },
  { label: "Linux home path", re: /\/home\/[^/\s]+/ },
  { label: "email address", re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  { label: "personal skills path", re: /~\/\.claude\/skills\// },
  { label: "personal harness path", re: /~\/\.claude\/harness\// },
];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

function privateLines(): string[] {
  const file = join(homedir(), ".rig", "private-words.txt");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

describe("bundled content has no personal data", () => {
  const files = walk(BUNDLE_DIR);

  test("the bundle is not empty", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  test("no home paths, emails or personal harness paths", () => {
    const hits: string[] = [];
    for (const file of files) {
      readFileSync(file, "utf8")
        .split(/\r?\n/)
        .forEach((line, i) => {
          for (const p of PATTERNS) {
            if (p.re.test(line)) hits.push(`${file}:${i + 1} (${p.label})`);
          }
        });
    }
    expect(hits).toEqual([]);
  });

  test("no private-words entries", () => {
    const words = privateLines();
    const hits = files.flatMap((file) =>
      findLeaks(readFileSync(file, "utf8"), words).map((hit) => `${file}:${hit}`),
    );
    expect(hits).toEqual([]);
  });
});
