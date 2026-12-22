import { expect, test } from "bun:test";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const LIMIT = 600;
/** Kept whole: one set of masking rules that is reviewed together. Don't add to this list; split. */
const EXEMPT = ["src/privacy/redact.ts"];

test(`no source file is over ${LIMIT} lines`, async () => {
  const long: string[] = [];
  for await (const file of new Bun.Glob("src/**/*.{ts,tsx}").scan(ROOT)) {
    const lines = (await Bun.file(join(ROOT, file)).text()).split("\n").length - 1;
    if (lines > LIMIT && !EXEMPT.includes(file)) long.push(`${file}: ${lines}`);
  }
  expect(long).toEqual([]);
});
