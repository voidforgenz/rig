import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDebugLog, routeConsole } from "../../../src/ui/debug-log.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fakeConsole() {
  const printed: string[] = [];
  const target = {
    log: (...a: unknown[]) => printed.push(`log ${a.join(" ")}`),
    info: (...a: unknown[]) => printed.push(`info ${a.join(" ")}`),
    warn: (...a: unknown[]) => printed.push(`warn ${a.join(" ")}`),
    error: (...a: unknown[]) => printed.push(`error ${a.join(" ")}`),
    debug: (...a: unknown[]) => printed.push(`debug ${a.join(" ")}`),
  };
  return { target, printed };
}

test("keeps only the newest lines", () => {
  const log = createDebugLog({ max: 2, now: () => 0 });
  log.write("info", "one");
  log.write("info", "two");
  log.write("warn", "three");
  expect(log.lines()).toEqual([
    "1970-01-01T00:00:00.000Z info two",
    "1970-01-01T00:00:00.000Z warn three",
  ]);
});

test("routes console calls to the log instead of the terminal, and restores them", () => {
  const log = createDebugLog({ now: () => 0 });
  const { target, printed } = fakeConsole();
  const restore = routeConsole(log, target as unknown as Console);

  target.error("Error handling notification", { method: "x" });
  target.log("count %d", 3);
  expect(printed).toEqual([]);
  expect(log.lines()).toEqual([
    "1970-01-01T00:00:00.000Z error Error handling notification { method: 'x' }",
    "1970-01-01T00:00:00.000Z log count 3",
  ]);

  restore();
  target.warn("after");
  expect(printed).toEqual(["warn after"]);
});

test("appends to a file when given one", () => {
  const dir = mkdtempSync(join(tmpdir(), "rig-debug-"));
  dirs.push(dir);
  const filePath = join(dir, "logs", "rig.log");
  const log = createDebugLog({ filePath, now: () => 0 });
  log.write("error", "boom");
  log.write("info", "again");
  expect(readFileSync(filePath, "utf8")).toBe(
    "1970-01-01T00:00:00.000Z error boom\n1970-01-01T00:00:00.000Z info again\n",
  );
});
