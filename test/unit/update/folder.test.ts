import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  clearStaged,
  endTrial,
  noteRunning,
  othersRunning,
  partialDir,
  readRecord,
  readStaged,
  takeLock,
  writeRecord,
} from "../../../src/update/folder.ts";
import { thisSystem } from "../../../src/update/list.ts";
import { newHome, putStaged, testKey } from "../../support/update.ts";

const DEAD_PID = 2 ** 22 + 12345;
const EXE = "/opt/rig";

const staged = (home: string, publicKey: string, current = "1.1.0") =>
  readStaged(home, { publicKey, current, system: thisSystem(), platform: process.platform });

test("a finished download is found, and its signature is checked on every read", () => {
  const home = newHome();
  const { publicKey, dir } = putStaged(home, { version: "1.2.0", by: "user" });
  expect(staged(home, publicKey)).toMatchObject({ version: "1.2.0", by: "user", dir });
  expect(staged(home, testKey().publicKey)).toBeUndefined();
  expect(staged(home, publicKey, "1.2.0")).toBeUndefined();
  writeFileSync(join(dir, "update.json"), "{}");
  expect(staged(home, publicKey)).toBeUndefined();
});

test("an unfinished download, one under another name and a bad version are not", () => {
  const home = newHome();
  const { publicKey, dir } = putStaged(home, { version: "1.2.0" });
  writeRecord(home, { bad: ["1.2.0"] });
  expect(staged(home, publicKey)).toBeUndefined();
  writeRecord(home, { bad: [] });
  expect(staged(home, publicKey)?.version).toBe("1.2.0");
  rmSync(join(dir, "done.json"));
  expect(staged(home, publicKey)).toBeUndefined();
  expect(staged(newHome(), publicKey)).toBeUndefined();
});

test("clearing removes the versions and nothing else", () => {
  const home = newHome();
  putStaged(home, { version: "1.2.0" });
  writeRecord(home, { bad: ["1.1.9"] });
  clearStaged(home);
  expect(readdirSync(join(home, "updates"))).toEqual(["state.json"]);
  clearStaged(newHome());
});

test("each download has a folder of its own; those of ended windows are removed", () => {
  const home = newHome();
  const own = partialDir(home);
  const dead = join(home, "updates", `partial-${DEAD_PID}-${Date.now()}`);
  mkdirSync(dead);
  partialDir(home);
  expect(existsSync(own)).toBe(true);
  expect(existsSync(dead)).toBe(false);
});

test("a lock is only let go by its holder", () => {
  const home = newHome();
  const release = takeLock(home);
  const path = join(home, "updates", "lock");
  writeFileSync(path, JSON.stringify({ pid: process.ppid, startedAt: Date.now(), exe: "" }));
  release?.();
  expect(existsSync(path)).toBe(true);
});

test("a record that is missing or damaged reads as empty", () => {
  const home = newHome();
  expect(readRecord(home)).toEqual({ bad: [] });
  mkdirSync(join(home, "updates"));
  writeFileSync(join(home, "updates", "state.json"), '{"bad": 5}');
  expect(readRecord(home)).toEqual({ bad: [] });
});

test("a trial ends only for the app it is about", () => {
  const home = newHome();
  const trial = { version: "1.2.0", from: "1.1.0", exe: EXE, backup: "/opt/.rig.old-1" };
  writeRecord(home, { bad: ["1.0.0"], trial });
  endTrial(home, "/elsewhere/rig");
  expect(readRecord(home).trial).toEqual(trial);
  endTrial(home, EXE);
  expect(readRecord(home)).toEqual({ bad: ["1.0.0"] });
});

test("one window holds the download lock; a dead one's is taken over", () => {
  const home = newHome();
  const release = takeLock(home);
  expect(release).toBeDefined();
  expect(takeLock(home)).toBeUndefined();
  release?.();
  const path = join(home, "updates", "lock");
  writeFileSync(path, JSON.stringify({ pid: DEAD_PID, startedAt: Date.now(), exe: "" }));
  const second = takeLock(home);
  expect(second).toBeDefined();
  second?.();
  // Unreadable: just being written, or left by a crash.
  writeFileSync(path, "");
  expect(takeLock(home)).toBeUndefined();
  utimesSync(path, 1, 1);
  const third = takeLock(home);
  expect(third).toBeDefined();
  third?.();
  expect(existsSync(path)).toBe(false);
});

test("other Rigs on the same app are counted; ended ones are forgotten", () => {
  const home = newHome();
  expect(othersRunning(home, EXE, 1)).toBe(0);
  const forget = noteRunning(home, EXE);
  expect(othersRunning(home, EXE, process.pid)).toBe(0);
  expect(othersRunning(home, EXE, 1)).toBe(1);
  expect(othersRunning(home, "/elsewhere/rig", 1)).toBe(0);
  noteRunning(home, EXE, DEAD_PID);
  // This pid runs, but the note is from before the machine last started.
  const old = join(home, "running", `${process.ppid}.json`);
  writeFileSync(old, JSON.stringify({ pid: process.ppid, startedAt: 1, exe: EXE }));
  expect(othersRunning(home, EXE, process.pid)).toBe(0);
  expect(readdirSync(join(home, "running"))).toEqual([`${process.pid}.json`]);
  forget();
  expect(othersRunning(home, EXE, 1)).toBe(0);
});
