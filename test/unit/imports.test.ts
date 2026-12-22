import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");

interface Edge {
  from: string;
  to: string;
}

/** The source folder a file belongs to: `ui` for `src/ui/hud/hud.tsx`, `main.ts` for the entry. */
const folder = (file: string) => file.split("/")[1] ?? file;

/** Every relative import between source files. */
async function edges(): Promise<Edge[]> {
  const found: Edge[] = [];
  for await (const file of new Bun.Glob("src/**/*.{ts,tsx}").scan(ROOT)) {
    const text = await Bun.file(join(ROOT, file)).text();
    for (const m of text.matchAll(/^(?:import|export)\s+[^;"]*?from\s+"(\.[^"]+)"/gm)) {
      const base = normalize(join(dirname(file), m[1] ?? ""));
      const to = [base, `${base}.ts`, `${base}.tsx`].find((p) => existsSync(join(ROOT, p)));
      if (to?.startsWith("src/")) found.push({ from: file, to });
    }
  }
  return found;
}

const all = await edges();

test("the scan finds the source's imports", () => {
  expect(all.length).toBeGreaterThan(300);
});

/**
 * What each source folder may import, types included. A folder lower in the list may use the ones
 * above it, never the reverse, so any folder can be read and tested with only what it names here.
 * Adding an entry is a design decision: see docs/architecture.md.
 */
const ALLOWED: Record<string, readonly string[]> = {
  platform: [],
  text: [],
  runner: [],
  update: ["platform"],
  git: ["platform"],
  bundle: ["platform"],
  privacy: ["platform"],
  state: ["bundle", "git", "privacy"],
  attach: ["platform", "state"],
  acp: ["platform", "state"],
  detectors: ["platform", "runner", "state", "text"],
  persist: ["detectors", "platform", "privacy", "runner", "state", "update"],
  observer: ["detectors", "platform", "runner", "state", "text"],
  housekeeping: ["persist", "platform", "privacy", "text"],
  session: ["acp", "attach", "persist", "runner", "state"],
  ui: [
    "attach",
    "bundle",
    "detectors",
    "git",
    "persist",
    "platform",
    "privacy",
    "runner",
    "state",
    "text",
    "update",
  ],
};
/** `app/` and `main.ts` put the pieces together, so they may import any folder. */
const ASSEMBLY = ["app", "main.ts"];

test("every source folder has an entry in the table", () => {
  const folders = new Set(all.flatMap((e) => [folder(e.from), folder(e.to)]));
  const known = [...Object.keys(ALLOWED), ...ASSEMBLY, "globals.d.ts"];
  expect([...folders].filter((f) => !known.includes(f))).toEqual([]);
});

test("folders import only what the table allows, types included", () => {
  const wrong = all.filter(({ from, to }) => {
    const [a, b] = [folder(from), folder(to)];
    return a !== b && !ASSEMBLY.includes(a) && !ALLOWED[a]?.includes(b);
  });
  expect(wrong.map((e) => `${e.from} -> ${e.to}`)).toEqual([]);
});

test("the table lists nothing unused, and only folders above", () => {
  const order = Object.keys(ALLOWED);
  for (const [from, targets] of Object.entries(ALLOWED)) {
    for (const to of targets) {
      expect(order.indexOf(to), `${from} -> ${to}`).toBeLessThan(order.indexOf(from));
      expect(
        all.some((e) => folder(e.from) === from && folder(e.to) === to),
        `${from} -> ${to} is unused`,
      ).toBe(true);
    }
  }
});

test("only main.ts imports from app/", () => {
  const wrong = all.filter((e) => folder(e.to) === "app" && !ASSEMBLY.includes(folder(e.from)));
  expect(wrong.map((e) => `${e.from} -> ${e.to}`)).toEqual([]);
});

test("no source files import each other in a loop, types included", () => {
  const next = new Map<string, string[]>();
  for (const { from, to } of all) next.set(from, [...(next.get(from) ?? []), to]);
  const done = new Set<string>();
  const loops: string[] = [];
  const walk = (file: string, path: string[]) => {
    if (path.includes(file)) {
      loops.push([...path.slice(path.indexOf(file)), file].join(" -> "));
      return;
    }
    if (done.has(file)) return;
    for (const to of next.get(file) ?? []) walk(to, [...path, file]);
    done.add(file);
  };
  for (const file of next.keys()) walk(file, []);
  expect(loops).toEqual([]);
});
