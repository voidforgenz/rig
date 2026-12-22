import { describe, expect, test } from "bun:test";
import { parseEtime, pidAlive, psElapsed } from "../../../src/platform/pid.ts";

describe("pidAlive", () => {
  test("this process is alive, an impossible pid is not", () => {
    expect(pidAlive(process.pid, Date.now())).toBe(true);
    expect(pidAlive(2 ** 22 + 12345, Date.now())).toBe(false);
  });

  test("a pid whose process started after the run did is a reused pid, not the run", () => {
    expect(pidAlive(process.pid, 0)).toBe(false);
  });

  test("win32 has no start time to read, so an existing pid counts as alive (fails safe)", () => {
    expect(psElapsed(process.pid, "darwin")).toBeNumber();
    expect(psElapsed(process.pid, "win32")).toBeUndefined();
    expect(pidAlive(process.pid, 0, (pid) => psElapsed(pid, "win32"))).toBe(true);
  });

  test("parseEtime reads ps elapsed times", () => {
    expect(parseEtime("05:03")).toBe(303);
    expect(parseEtime(" 02:03:04\n")).toBe(7384);
    expect(parseEtime("1-02:03:04")).toBe(93784);
    expect(parseEtime("")).toBeUndefined();
    expect(parseEtime("soon")).toBeUndefined();
  });
});
