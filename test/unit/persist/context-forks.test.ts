import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contextForksPath, createForkStore } from "../../../src/persist/context-forks.ts";

const root = () => mkdtempSync(join(tmpdir(), "rig-forks-"));

/** A window: its own pid and start time; `dead` lists the pids that are no longer running. */
const window = (home: string, pid: number, dead: number[] = [], errors: string[] = []) =>
  createForkStore({
    root: home,
    pid,
    startedAt: 1,
    alive: (p) => !dead.includes(p),
    onError: (m) => errors.push(m),
  });

const ids = (home: string) =>
  (
    JSON.parse(readFileSync(contextForksPath(home), "utf8")) as { forks: Array<{ id: string }> }
  ).forks
    .map((f) => f.id)
    .sort();

describe("context fork store (<rig home>/context-forks.json)", () => {
  test("add persists the id with its cwd; remove drops it", () => {
    const home = root();
    const store = window(home, 10);
    store.add("f1", "/project");
    store.add("f2", "/other");
    expect(ids(home)).toEqual(["f1", "f2"]);
    const saved = JSON.parse(readFileSync(contextForksPath(home), "utf8"));
    expect(saved.forks[0]).toMatchObject({ id: "f1", cwd: "/project", pid: 10 });
    store.remove("f1");
    expect(ids(home)).toEqual(["f2"]);
  });

  test("leftovers are the ids of windows that are no longer running, never a live window's", () => {
    const home = root();
    window(home, 10).add("old", "/p");
    window(home, 20).add("live-other", "/p");
    const me = window(home, 30, [10]);
    me.add("mine", "/p");
    expect(me.leftovers()).toEqual(["old"]);
  });

  test("two windows sharing the file don't lose each other's ids", () => {
    const home = root();
    const a = window(home, 10);
    const b = window(home, 20);
    a.add("a1", "/p");
    b.add("b1", "/p");
    a.add("a2", "/p");
    b.remove("b1");
    b.add("b2", "/p");
    a.remove("a1");
    expect(ids(home)).toEqual(["a2", "b2"]);
  });

  test("a missing file is empty", () => {
    const home = root();
    const errors: string[] = [];
    expect(window(home, 10, [], errors).leftovers()).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("a corrupt file is reported and started afresh, never thrown", () => {
    const home = root();
    writeFileSync(contextForksPath(home), "{not json");
    const errors: string[] = [];
    const store = window(home, 30, [10], errors);
    expect(store.leftovers()).toEqual([]);
    store.add("f1", "/p");
    expect(ids(home)).toEqual(["f1"]);
    expect(errors.join("\n")).toContain("context-forks.json");
  });

  test("a file of the wrong shape is started afresh", () => {
    const home = root();
    writeFileSync(contextForksPath(home), JSON.stringify({ v: 1, forks: [{ id: 3 }] }));
    const store = window(home, 30, [10]);
    expect(store.leftovers()).toEqual([]);
    store.add("f1", "/p");
    expect(ids(home)).toEqual(["f1"]);
  });

  test("a write error is reported, never thrown", () => {
    const errors: string[] = [];
    const store = createForkStore({
      root: root(),
      pid: 10,
      startedAt: 1,
      alive: () => true,
      onError: (m) => errors.push(m),
      write: () => {
        throw new Error("disk full");
      },
    });
    expect(() => store.add("f1", "/p")).not.toThrow();
    expect(() => store.remove("f1")).not.toThrow();
    expect(errors.join("\n")).toContain("disk full");
  });
});
