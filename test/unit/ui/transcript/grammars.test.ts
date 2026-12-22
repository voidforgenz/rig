import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { getTreeSitterClient, infoStringToFiletype } from "@opentui/core";
import {
  GRAMMARS,
  grammarParsers,
  registerGrammars,
} from "../../../../src/ui/transcript/grammars.ts";

const SAMPLES: Record<string, string> = {
  python: "def f(x):\n  return 'a'",
  bash: 'for i in 1 2; do echo "$i"; done',
  json: '{"a": 1}',
  rust: 'fn main() { let s = "x"; }',
  go: 'func main() { s := "x" }',
  css: ".a { color: red; }",
  html: '<div class="x">hi</div>',
};

test("from source each grammar and its highlights are files in its package", () => {
  const parsers = grammarParsers();
  expect(parsers.map((p) => p.filetype)).toEqual(GRAMMARS.map((g) => g.filetype));
  for (const p of parsers) {
    const files = [p.wasm, ...p.queries.highlights];
    for (const file of files) {
      expect(isAbsolute(file)).toBe(true);
      expect(file).toContain(`tree-sitter-${p.filetype}`);
      expect(existsSync(file)).toBe(true);
    }
  }
});

test("every added grammar loads and colours its language", async () => {
  registerGrammars();
  const client = getTreeSitterClient();
  await client.initialize();
  expect(GRAMMARS.map((g) => g.filetype).sort()).toEqual(Object.keys(SAMPLES).sort());
  for (const [filetype, source] of Object.entries(SAMPLES)) {
    const result = await client.highlightOnce(source, filetype);
    expect(result.error).toBeUndefined();
    expect(result.highlights?.length ?? 0).toBeGreaterThan(0);
  }
}, 30_000);

test("short fence names reach the right grammar", async () => {
  registerGrammars();
  const client = getTreeSitterClient();
  await client.initialize();
  const fences: Array<[string, string]> = [
    ["py", SAMPLES.python ?? ""],
    ["sh", SAMPLES.bash ?? ""],
    ["shell", SAMPLES.bash ?? ""],
    ["zsh", SAMPLES.bash ?? ""],
    ["rs", SAMPLES.rust ?? ""],
    ["golang", SAMPLES.go ?? ""],
  ];
  for (const [fence, source] of fences) {
    const filetype = infoStringToFiletype(fence) ?? fence;
    const result = await client.highlightOnce(source, filetype);
    expect(result.highlights?.length ?? 0).toBeGreaterThan(0);
  }
}, 30_000);
