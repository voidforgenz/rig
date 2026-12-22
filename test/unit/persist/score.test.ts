import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  lastSessionTools,
  readScores,
  scorePath,
  totalExcept,
  writeSessionScore,
} from "../../../src/persist/score.ts";

const tempFile = () => join(mkdtempSync(join(tmpdir(), "rig-score-")), "p", "score.json");
const s = (tools: number, added: number, removed: number) => ({ tools, added, removed });

test("scorePath is score.json in the project's .rig folder", () => {
  expect(scorePath("/r")).toBe(join("/r", ".rig", "score.json"));
});

test("unreadable files and bad entries", () => {
  const path = tempFile();
  expect(readScores(path)).toEqual({});
  writeSessionScore(path, "seed", s(1, 1, 1));
  writeFileSync(path, "{");
  expect(readScores(path)).toEqual({});
  writeFileSync(path, "[]");
  expect(readScores(path)).toEqual({});
  writeFileSync(path, JSON.stringify({ a: { tools: "x" }, b: s(1, 2, 3) }));
  expect(readScores(path)).toEqual({ b: s(1, 2, 3) });
});

test("writing a session twice keeps one entry with the second values", () => {
  const path = tempFile();
  writeSessionScore(path, "a", s(1, 1, 1));
  writeSessionScore(path, "a", s(2, 3, 4));
  expect(readScores(path)).toEqual({ a: s(2, 3, 4) });
});

test("an entry never goes down: each field keeps the larger of stored and new", () => {
  const path = tempFile();
  writeSessionScore(path, "a", s(5, 10, 4));
  writeSessionScore(path, "a", s(3, 12, 1));
  expect(readScores(path)).toEqual({ a: s(5, 12, 4) });
});

test("another window's entry survives a write", () => {
  const path = tempFile();
  writeSessionScore(path, "a", s(1, 2, 3));
  writeSessionScore(path, "b", s(4, 5, 6));
  expect(readScores(path)).toEqual({ a: s(1, 2, 3), b: s(4, 5, 6) });
});

test("totalExcept sums everything but one session", () => {
  expect(totalExcept({ a: s(1, 2, 3), b: s(4, 5, 6) }, "a")).toEqual(s(4, 5, 6));
});

const saved = (name: string, state: "done" | "failed" = "done") => ({
  name,
  command: false,
  state,
});

test("an entry round-trips its time and last tools", () => {
  const path = tempFile();
  const last = [{ ...saved("Read a.ts"), detail: "src", detailKind: "path" as const }];
  writeSessionScore(path, "a", s(1, 0, 0), last, 500);
  expect(readScores(path)).toEqual({ a: { ...s(1, 0, 0), at: 500, last } });
});

test("an old entry without at or last still parses", () => {
  const path = tempFile();
  writeSessionScore(path, "seed", s(1, 1, 1));
  writeFileSync(path, JSON.stringify({ old: s(2, 3, 4) }));
  expect(readScores(path)).toEqual({ old: s(2, 3, 4) });
});

test("last and at are replaced, not merged, while the numbers still max-merge", () => {
  const path = tempFile();
  writeSessionScore(path, "a", s(5, 10, 4), [saved("one"), saved("two")], 100);
  writeSessionScore(path, "a", s(3, 12, 1), [saved("three", "failed")], 200);
  expect(readScores(path)).toEqual({
    a: { ...s(5, 12, 4), at: 200, last: [saved("three", "failed")] },
  });
});

test("lastSessionTools picks the newest other session", () => {
  const scores = {
    a: { ...s(1, 0, 0), at: 100, last: [saved("a")] },
    b: { ...s(1, 0, 0), at: 300, last: [saved("b")] },
    me: { ...s(1, 0, 0), at: 900, last: [saved("me")] },
    old: s(1, 0, 0),
  };
  expect(lastSessionTools(scores, "me").map((r) => r.name)).toEqual(["b"]);
  expect(lastSessionTools({ me: scores.me, old: scores.old }, "me")).toEqual([]);
  expect(lastSessionTools({}, "me")).toEqual([]);
});

test("lastSessionTools skips a newer session that saved no tools", () => {
  const scores = {
    a: { ...s(1, 0, 0), at: 100, last: [saved("a")] },
    empty: { ...s(0, 0, 0), at: 300, last: [] },
  };
  expect(lastSessionTools(scores, "me").map((r) => r.name)).toEqual(["a"]);
});

test("a bad last never costs the numbers: bad rows drop, extra rows truncate", () => {
  const path = tempFile();
  writeSessionScore(path, "seed", s(1, 1, 1));
  const rows = Array.from({ length: 8 }, (_, i) => saved(`t${i}`));
  writeFileSync(
    path,
    JSON.stringify({
      garbage: { ...s(2, 3, 4), at: 5, last: "nope" },
      mixed: {
        ...s(1, 1, 1),
        at: 6,
        last: [saved("ok"), { name: 3 }, { ...saved("x"), state: "weird" }],
      },
      long: { ...s(1, 0, 0), at: 7, last: rows },
    }),
  );
  const read = readScores(path);
  expect(read.garbage).toEqual(s(2, 3, 4));
  expect(read.mixed?.last).toEqual([saved("ok")]);
  expect(read.long?.last?.map((r) => r.name)).toEqual(["t0", "t1", "t2", "t3", "t4", "t5"]);
});
