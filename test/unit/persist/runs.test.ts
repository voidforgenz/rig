import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createRunRecorder,
  listRuns,
  type RunRecord,
  type RunTab,
  readRuns,
} from "../../../src/persist/runs.ts";

const root = () => mkdtempSync(join(tmpdir(), "rig-runs-"));

const tab = (sessionId: string, earlier: string[] = []): RunTab => ({
  sessionId,
  earlier,
  lastActiveAt: 1,
});

const run = (id: string, updatedAt: number, tabs: RunTab[], extra: Partial<RunRecord> = {}) =>
  ({
    v: 1,
    id,
    cwd: "/p",
    pid: 99999,
    startedAt: 1,
    updatedAt,
    tabs,
    ...extra,
  }) satisfies RunRecord;

const opts = { cwd: "/p", currentRunId: "cur", alive: () => false };

describe("createRunRecorder", () => {
  test("id is startedAt-pid and sync writes runs/<id>.json atomically", () => {
    const dir = root();
    let t = 100;
    const rec = createRunRecorder({
      root: dir,
      cwd: "/p",
      pid: 7,
      now: () => t++,
    });
    expect(rec.id).toBe("100-7");
    rec.sync([tab("a")]);
    rec.sync([tab("a"), tab("b")]);
    const file = join(dir, "runs", "100-7.json");
    const saved = JSON.parse(readFileSync(file, "utf8")) as RunRecord;
    expect(saved).toMatchObject({ v: 1, id: "100-7", cwd: "/p", pid: 7, startedAt: 100 });
    expect(saved.updatedAt).toBe(102);
    expect(saved.tabs.map((x) => x.sessionId)).toEqual(["a", "b"]);
    // no temp files left behind
    expect(readdirSync(join(dir, "runs"))).toEqual(["100-7.json"]);
  });

  test("a tab's model survives the round trip", () => {
    const dir = root();
    const rec = createRunRecorder({ root: dir, cwd: "/p", pid: 7, now: () => 5 });
    rec.sync([{ ...tab("a"), model: "opus" }]);
    expect((readRuns(dir)[0] as RunRecord).tabs[0]?.model).toBe("opus");
  });

  test("a tab's carried stages survive the round trip", () => {
    const dir = root();
    const rec = createRunRecorder({ root: dir, cwd: "/p", pid: 7, now: () => 5 });
    rec.sync([{ ...tab("a"), carried: ["design", "testing"] }]);
    expect((readRuns(dir)[0] as RunRecord).tabs[0]?.carried).toEqual(["design", "testing"]);
  });

  test("a tab's context reading survives the round trip; a tab without one has none", () => {
    const dir = root();
    const rec = createRunRecorder({ root: dir, cwd: "/p", pid: 7, now: () => 5 });
    const context = { used: 84_400, size: 1_000_000, model: "claude-opus-5-5" };
    rec.sync([{ ...tab("a"), context }, tab("b")]);
    const tabs = (readRuns(dir)[0] as RunRecord).tabs;
    expect(tabs[0]?.context).toEqual(context);
    expect(tabs[1]).not.toHaveProperty("context");
  });

  test("an older record without context readings still loads", () => {
    const dir = root();
    mkdirSync(join(dir, "runs"));
    writeFileSync(join(dir, "runs", "old.json"), JSON.stringify(run("old", 1, [tab("a")])));
    expect(readRuns(dir).map((r) => r.tabs)).toEqual([[tab("a")]]);
  });

  test("a record with a malformed context reading is skipped, not misread", () => {
    const dir = root();
    mkdirSync(join(dir, "runs"));
    const bad = run("x", 1, [{ ...tab("a"), context: { used: "lots" } as never }]);
    writeFileSync(join(dir, "runs", "x.json"), JSON.stringify(bad));
    expect(readRuns(dir)).toEqual([]);
  });

  test("a record with an unknown carried stage is skipped, not misread", () => {
    const dir = root();
    mkdirSync(join(dir, "runs"));
    const bad = run("x", 1, [{ ...tab("a"), carried: ["vibes" as never] }]);
    writeFileSync(join(dir, "runs", "x.json"), JSON.stringify(bad));
    expect(readRuns(dir)).toEqual([]);
  });

  test("updatedAt moves forward on each sync", () => {
    const dir = root();
    let t = 1;
    const rec = createRunRecorder({ root: dir, cwd: "/p", pid: 7, now: () => t++ });
    rec.sync([tab("a")]);
    const first = (readRuns(dir)[0] as RunRecord).updatedAt;
    rec.sync([tab("a")]);
    expect((readRuns(dir)[0] as RunRecord).updatedAt).toBeGreaterThan(first);
  });

  test("sync([]) before any session writes nothing; after tabs it still writes", () => {
    const dir = root();
    const rec = createRunRecorder({ root: dir, cwd: "/p", pid: 7, now: () => 5 });
    rec.sync([]);
    expect(existsSync(join(dir, "runs"))).toBe(false);
    rec.sync([tab("a")]);
    rec.sync([]);
    const saved = JSON.parse(readFileSync(join(dir, "runs", "5-7.json"), "utf8")) as RunRecord;
    expect(saved.tabs).toEqual([]);
  });

  test("uses the injected write and swallows disk errors", () => {
    const calls: string[] = [];
    const rec = createRunRecorder({
      root: "/nowhere",
      cwd: "/p",
      pid: 7,
      now: () => 5,
      write: (path, text) => {
        calls.push(path);
        JSON.parse(text);
        throw new Error("disk full");
      },
    });
    expect(() => rec.sync([tab("a")])).not.toThrow();
    expect(calls).toEqual(["/nowhere/runs/5-7.json"]);
  });
});

describe("readRuns", () => {
  test("skips corrupt files, wrong versions and non-json files", () => {
    const dir = root();
    mkdirSync(join(dir, "runs"));
    writeFileSync(join(dir, "runs", "ok.json"), JSON.stringify(run("ok", 1, [tab("a")])));
    writeFileSync(join(dir, "runs", "bad.json"), "{nope");
    writeFileSync(join(dir, "runs", "v2.json"), JSON.stringify({ ...run("v2", 1, []), v: 2 }));
    writeFileSync(join(dir, "runs", "notes.txt"), "x");
    expect(readRuns(dir).map((r) => r.id)).toEqual(["ok"]);
  });

  test("returns [] when there is no runs dir", () => {
    expect(readRuns(root())).toEqual([]);
  });
});

describe("listRuns", () => {
  test("a limit keeps only the newest runs", () => {
    const records = [1, 2, 3, 4, 5].map((n) => run(`r${n}`, n, [tab(`s${n}`)]));
    expect(listRuns(records, { ...opts, limit: 3 }).map((r) => r.id)).toEqual(["r5", "r4", "r3"]);
    expect(listRuns(records, opts)).toHaveLength(5);
  });

  test("keeps only matching cwd, drops the current run", () => {
    const out = listRuns(
      [
        run("a", 1, [tab("s1")]),
        run("b", 2, [tab("s2")], { cwd: "/other" }),
        run("cur", 3, [tab("s3")]),
      ],
      opts,
    );
    expect(out.map((r) => r.id)).toEqual(["a"]);
  });

  test("drops runs whose pid is alive and not this process", () => {
    const out = listRuns([run("live", 1, [tab("s1")], { pid: 5 }), run("dead", 2, [tab("s2")])], {
      ...opts,
      alive: (pid) => pid === 5,
    });
    expect(out.map((r) => r.id)).toEqual(["dead"]);
  });

  test("a session stays only in the newest run; emptied runs drop; newest first", () => {
    const out = listRuns(
      [
        run("old", 1, [tab("s1"), tab("s2")]),
        run("new", 5, [tab("s1")]),
        run("only", 3, [tab("s9")]),
        run("emptied", 2, [tab("s1")]),
      ],
      opts,
    );
    expect(out.map((r) => r.id)).toEqual(["new", "only", "old"]);
    expect(out.find((r) => r.id === "old")?.tabs.map((x) => x.sessionId)).toEqual(["s2"]);
  });

  test("earlier sessions do not count for ownership", () => {
    const out = listRuns([run("old", 1, [tab("s1")]), run("new", 5, [tab("s2", ["s1"])])], opts);
    expect(out.map((r) => r.id)).toEqual(["new", "old"]);
    expect(out.find((r) => r.id === "old")?.tabs).toHaveLength(1);
  });

  test("a session restored into the current run is not offered from the old run", () => {
    const out = listRuns(
      [
        run("old", 1, [tab("s1")]),
        run("old2", 2, [tab("s2"), tab("s3")]),
        run("cur", 5, [tab("s1"), tab("s2")]),
      ],
      opts,
    );
    expect(out.map((r) => r.id)).toEqual(["old2"]);
    expect(out[0]?.tabs.map((x) => x.sessionId)).toEqual(["s3"]);
  });

  test("a session owned by a live run in another process is not offered from the old run", () => {
    const out = listRuns([run("old", 1, [tab("s1")]), run("live", 5, [tab("s1")], { pid: 5 })], {
      ...opts,
      alive: (pid) => pid === 5,
    });
    expect(out).toEqual([]);
  });

  test("drops runs with no tabs", () => {
    expect(listRuns([run("a", 1, [])], opts)).toEqual([]);
  });
});

describe("listRuns liveness", () => {
  test("asks about each run's pid together with when that run started", () => {
    const asked: Array<[number, number]> = [];
    listRuns([run("r", 2, [tab("s1")], { pid: 5 })], {
      ...opts,
      alive: (pid, startedAt) => {
        asked.push([pid, startedAt]);
        return false;
      },
    });
    expect(asked).toEqual([[5, run("r", 2, []).startedAt]]);
  });
});
