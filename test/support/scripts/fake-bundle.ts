// Test helper: a small fake plugin on disk, keyed like BUNDLE_FILES.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const FAKE_CONTENT: Readonly<Record<string, string>> = {
  ".claude-plugin/plugin.json": '{"name":"fake"}\n',
  "skills/do/SKILL.md": "# do\n",
  "skills/do/references/a.md": "alpha\n",
  "skills/do/references/b.md": "beta\r\n\u0000bytes\n",
};

/** Flat source files with hashed-looking names, as a binary embeds them. */
export function writeFakeSource(dir: string): void {
  mkdirSync(dir, { recursive: true });
  for (const [i, text] of Object.values(FAKE_CONTENT).entries()) {
    writeFileSync(join(dir, `file-${i}-x1y2.bin`), text);
  }
}

export function fakeFiles(dir: string): Record<string, string> {
  return Object.fromEntries(
    Object.keys(FAKE_CONTENT).map((rel, i) => [rel, join(dir, `file-${i}-x1y2.bin`)]),
  );
}
