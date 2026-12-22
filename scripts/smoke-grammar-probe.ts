/**
 * Built into a throwaway binary by smoke-binary.ts with the release build options: registers Rig's
 * extra grammars and highlights a sample of each in OpenTUI's parser worker, then prints one JSON
 * line `{ paths, results }` and exits 0 only when every language came back coloured.
 */
import { getTreeSitterClient } from "@opentui/core";
import { GRAMMARS, registerGrammars } from "../src/ui/transcript/grammars.ts";

const SAMPLES: Record<string, string> = {
  python: "def f(x):\n  return 'a'",
  bash: 'for i in 1 2; do echo "$i"; done',
  json: '{"a": 1}',
  rust: 'fn main() { let s = "x"; }',
  go: 'func main() { s := "x" }',
  css: ".a { color: red; }",
  html: '<div class="x">hi</div>',
};

registerGrammars();
const client = getTreeSitterClient();
await client.initialize();
const results: Record<string, number | string> = {};
for (const g of GRAMMARS) {
  const result = await client.highlightOnce(SAMPLES[g.filetype] ?? "", g.filetype);
  results[g.filetype] = result.error ? String(result.error) : (result.highlights?.length ?? 0);
}
const paths = GRAMMARS.flatMap((g) => [g.wasm, g.highlights]);
console.log(JSON.stringify({ paths, results }));
await client.destroy();
process.exit(Object.values(results).every((r) => typeof r === "number" && r > 0) ? 0 : 1);
