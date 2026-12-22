import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  formatOpenLoops,
  mergeOpenLoops,
  type OpenLoopsFile,
  openLoopsPath,
  parseOpenLoops,
  readOpenLoops,
  writeOpenLoops,
} from "../../../src/persist/open-loops.ts";

const tempRoot = () => mkdtempSync(join(tmpdir(), "rig-loops-"));
/** Noon local time, so the heading date never depends on the time zone. */
const day = (d: number) => new Date(2026, 10, d, 12).getTime();
const read = (root: string) => readFileSync(openLoopsPath(root), "utf8");
const write = (root: string, text: string) => {
  mkdirSync(join(root, ".rig"), { recursive: true });
  writeFileSync(openLoopsPath(root), text);
};

test("openLoopsPath is open-loops.md in the project's .rig folder", () => {
  expect(openLoopsPath("/r")).toBe(join("/r", ".rig", "open-loops.md"));
});

test("format writes the file Rig owns, and parse reads it back unchanged", () => {
  const file: OpenLoopsFile = {
    sessions: [
      {
        id: "b",
        at: day(17),
        heading: "Wiring the recap block",
        loops: [
          { text: "Fix the tests", done: false },
          { text: "Write the docs", done: true },
        ],
      },
      { id: "a", at: day(16), heading: "Untitled session", loops: [{ text: "Ship", done: false }] },
    ],
    closed: ["decide the ttl"],
  };
  const text = formatOpenLoops(file);
  expect(text).toBe(
    [
      "# Open loops",
      "",
      "<!-- Written by Rig. Tick a line to close it ([x]); Rig drops it on the next write and never adds it back. -->",
      "",
      "## Wiring the recap block · 2026-11-17",
      `<!-- session: b at: ${day(17)} -->`,
      "- [ ] Fix the tests",
      "- [x] Write the docs",
      "",
      "## Untitled session · 2026-11-16",
      `<!-- session: a at: ${day(16)} -->`,
      "- [ ] Ship",
      "",
      '<!-- closed: ["decide the ttl"] -->',
      "",
    ].join("\n"),
  );
  expect(parseOpenLoops(text)).toEqual(file);
  expect(formatOpenLoops(parseOpenLoops(text))).toBe(text);
});

test("hand-edited junk is ignored, a bad closed list counts as empty", () => {
  const text = [
    "# Open loops",
    "some note the user typed",
    "- [ ] a loop before any session",
    "## Recap · 2026-11-17",
    `<!-- session: s at: ${day(17)} -->`,
    "- [ ] Keep me",
    "* [ ] not our bullet",
    "-  [ ]",
    "- [X] Done upper",
    "## A heading with no session line",
    "- [ ] orphan",
    "<!-- session: broken -->",
    "<!-- closed: [not json -->",
  ].join("\n");
  expect(parseOpenLoops(text)).toEqual({
    sessions: [
      {
        id: "s",
        at: day(17),
        heading: "Recap",
        loops: [
          { text: "Keep me", done: false },
          { text: "Done upper", done: true },
        ],
      },
    ],
    closed: [],
  });
  expect(parseOpenLoops('<!-- closed: {"a":1} -->').closed).toEqual([]);
  expect(parseOpenLoops('<!-- closed: ["x", 2] -->').closed).toEqual(["x"]);
  expect(parseOpenLoops("")).toEqual({ sessions: [], closed: [] });
});

test("a ticked line closes: it is dropped and never comes back, in any session", () => {
  const parsed: OpenLoopsFile = {
    sessions: [
      {
        id: "a",
        at: day(16),
        heading: "A",
        loops: [
          { text: "Decide  the TTL", done: true },
          { text: "Ship", done: false },
        ],
      },
    ],
    closed: [],
  };
  const merged = mergeOpenLoops(parsed, {
    sessionId: "b",
    at: day(17),
    heading: "B",
    loops: ["decide the ttl", "Write docs"],
  });
  expect(merged).toEqual({
    sessions: [
      { id: "b", at: day(17), heading: "B", loops: [{ text: "Write docs", done: false }] },
      { id: "a", at: day(16), heading: "A", loops: [{ text: "Ship", done: false }] },
    ],
    closed: ["decide the ttl"],
  });
  // The session that had it reports it again: still closed.
  const again = mergeOpenLoops(merged, {
    sessionId: "a",
    at: day(18),
    heading: "A",
    loops: ["Decide the TTL", "Ship"],
  });
  expect(again.sessions[0]).toEqual({
    id: "a",
    at: day(18),
    heading: "A",
    loops: [{ text: "Ship", done: false }],
  });
});

test("the update replaces its session's loops; a session left with none is dropped", () => {
  const parsed: OpenLoopsFile = {
    sessions: [{ id: "a", at: day(16), heading: "A", loops: [{ text: "Old", done: false }] }],
    closed: [],
  };
  expect(
    mergeOpenLoops(parsed, { sessionId: "a", at: day(17), heading: "A2", loops: ["New"] }).sessions,
  ).toEqual([{ id: "a", at: day(17), heading: "A2", loops: [{ text: "New", done: false }] }]);
  expect(
    mergeOpenLoops(parsed, { sessionId: "a", at: day(17), heading: "A", loops: [] }).sessions,
  ).toEqual([]);
});

test("only the 5 newest sessions with loops are kept", () => {
  const sessions = [1, 2, 3, 4, 5, 6].map((d) => ({
    id: `s${d}`,
    at: day(d),
    heading: `S${d}`,
    loops: [{ text: `loop ${d}`, done: false }],
  }));
  // One more with only a ticked line: it has no loops left, so it doesn't take a place.
  sessions.push({ id: "t", at: day(9), heading: "T", loops: [{ text: "gone", done: true }] });
  const merged = mergeOpenLoops(
    { sessions, closed: [] },
    { sessionId: "new", at: day(10), heading: "N", loops: ["fresh"] },
  );
  expect(merged.sessions.map((s) => s.id)).toEqual(["new", "s6", "s5", "s4", "s3"]);
});

test("closed keeps its newest 200 entries", () => {
  const closed = Array.from({ length: 200 }, (_, i) => `old ${i}`);
  const merged = mergeOpenLoops(
    {
      sessions: [{ id: "a", at: day(1), heading: "A", loops: [{ text: "Newest", done: true }] }],
      closed,
    },
    { sessionId: "a", at: day(2), heading: "A", loops: [] },
  );
  expect(merged.closed).toHaveLength(200);
  expect(merged.closed[0]).toBe("old 1");
  expect(merged.closed.at(-1)).toBe("newest");
});

test("loop text and headings are kept to one line", () => {
  const merged = mergeOpenLoops(
    { sessions: [], closed: [] },
    { sessionId: "a", at: day(1), heading: "Two\nlines", loops: ["a\n  b", "  ", "A B"] },
  );
  expect(merged.sessions).toEqual([
    { id: "a", at: day(1), heading: "Two lines", loops: [{ text: "a b", done: false }] },
  ]);
  const text = formatOpenLoops({ ...merged, closed: ["x --> y"] });
  expect(parseOpenLoops(text)).toEqual({ ...merged, closed: ["x --> y"] });
});

test("writeOpenLoops creates the file, and skips empty loops for a session with no section", () => {
  const root = tempRoot();
  expect(writeOpenLoops(root, { sessionId: "a", at: day(1), heading: "A", loops: [] })).toBe(
    undefined,
  );
  expect(existsSync(openLoopsPath(root))).toBe(false);
  expect(
    writeOpenLoops(root, { sessionId: "a", at: day(1), heading: "A", loops: ["Ship"] }),
  ).toBeUndefined();
  expect(read(root)).toContain("- [ ] Ship");
  // Now it has a section: empty loops clear it.
  writeOpenLoops(root, { sessionId: "a", at: day(2), heading: "A", loops: [] });
  expect(read(root)).not.toContain("Ship");
  expect(read(root)).not.toContain("session: a");
});

test("writeOpenLoops re-reads first, so another window's write and ticks survive", () => {
  const root = tempRoot();
  writeOpenLoops(root, { sessionId: "a", at: day(1), heading: "A", loops: ["Ship", "Docs"] });
  // Another Rig window writes its session, and the user ticks a line, before this write.
  writeOpenLoops(root, { sessionId: "b", at: day(2), heading: "B", loops: ["Other"] });
  write(root, read(root).replace("- [ ] Docs", "- [x] Docs"));
  writeOpenLoops(root, { sessionId: "a", at: day(3), heading: "A", loops: ["Ship", "Docs"] });
  const after = parseOpenLoops(read(root));
  expect(after.sessions.map((s) => [s.id, s.loops.map((l) => l.text)])).toEqual([
    ["a", ["Ship"]],
    ["b", ["Other"]],
  ]);
  expect(after.closed).toEqual(["docs"]);
});

test("writeOpenLoops leaves the file alone when nothing changes", () => {
  const root = tempRoot();
  const update = { sessionId: "a", at: day(1), heading: "A", loops: ["Ship"] };
  writeOpenLoops(root, update);
  const before = statSync(openLoopsPath(root)).mtimeMs;
  writeFileSync(join(root, ".rig", "marker"), "");
  Bun.sleepSync(5);
  writeOpenLoops(root, update);
  expect(statSync(openLoopsPath(root)).mtimeMs).toBe(before);
});

test("writeOpenLoops never throws: a disk error is a warning", () => {
  const root = tempRoot();
  // `.rig` is a file, so the folder can't be made.
  writeFileSync(join(root, ".rig"), "");
  const warning = writeOpenLoops(root, { sessionId: "a", at: day(1), heading: "A", loops: ["x"] });
  expect(warning).toStartWith("open-loops.md:");
});

test("writeOpenLoops never overwrites a file it could not read (only ENOENT means empty)", () => {
  const root = tempRoot();
  write(root, "# mine\n- [ ] keep me\n");
  const read = () => {
    throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
  };
  const warning = writeOpenLoops(
    root,
    { sessionId: "a", at: day(1), heading: "A", loops: ["x"] },
    { read },
  );
  expect(warning).toStartWith("open-loops.md:");
  expect(warning).toContain("EACCES");
  expect(readFileSync(openLoopsPath(root), "utf8")).toBe("# mine\n- [ ] keep me\n");
});

test("readOpenLoops: unticked loops, newest session first, in file order", () => {
  const root = tempRoot();
  expect(readOpenLoops(root)).toEqual([]);
  write(
    root,
    [
      "## Old · 2026-11-01",
      `<!-- session: o at: ${day(1)} -->`,
      "- [ ] old one",
      "## New · 2026-11-02",
      `<!-- session: n at: ${day(2)} -->`,
      "- [ ] new one",
      "- [x] ticked",
      "- [ ] new two",
    ].join("\n"),
  );
  expect(readOpenLoops(root)).toEqual(["new one", "new two", "old one"]);
});
