import { describe, expect, mock, test } from "bun:test";
import { createEventLog } from "../../../src/state/event-log.ts";
import type { RigEvent } from "../../../src/state/events.ts";

const body = (text: string) => ({ type: "user_prompt" as const, sessionId: "s", text });

describe("EventLog", () => {
  test("append stamps increasing seq and the clock time", () => {
    let t = 100;
    const log = createEventLog({ now: () => t++ });
    const a = log.append(body("a"));
    const b = log.append(body("b"));
    expect([a.seq, a.at, b.seq, b.at]).toEqual([1, 100, 2, 101]);
    expect(log.all().map((e) => e.seq)).toEqual([1, 2]);
  });

  test("appendAll notifies listeners once with the batch", () => {
    const log = createEventLog();
    const seen: RigEvent[][] = [];
    log.subscribe((batch) => seen.push([...batch]));
    log.appendAll([body("a"), body("b")]);
    log.append(body("c"));
    expect(seen.map((b) => b.map((e) => e.seq))).toEqual([[1, 2], [3]]);
  });

  test("empty batch does not notify", () => {
    const log = createEventLog();
    const listener = mock(() => {});
    log.subscribe(listener);
    log.appendAll([]);
    expect(listener).not.toHaveBeenCalled();
  });

  test("unsubscribe stops notifications", () => {
    const log = createEventLog();
    const listener = mock(() => {});
    const off = log.subscribe(listener);
    off();
    log.append(body("a"));
    expect(listener).not.toHaveBeenCalled();
  });

  test("a throwing listener does not stop others or lose the event", () => {
    const log = createEventLog();
    const second = mock(() => {});
    log.subscribe(() => {
      throw new Error("boom");
    });
    log.subscribe(second);
    expect(() => log.append(body("a"))).toThrow("boom");
    expect(second).toHaveBeenCalledTimes(1);
    expect(log.all()).toHaveLength(1);
  });

  test("keep retains only the newest events; seq keeps counting and listeners get every batch", () => {
    const log = createEventLog({ keep: 2 });
    const seen: number[] = [];
    log.subscribe((batch) => seen.push(...batch.map((e) => e.seq)));
    log.appendAll([body("a"), body("b"), body("c")]);
    log.append(body("d"));
    expect(log.all().map((e) => e.seq)).toEqual([3, 4]);
    expect(seen).toEqual([1, 2, 3, 4]);
  });

  test("without keep, nothing is dropped", () => {
    const log = createEventLog();
    for (let i = 0; i < 500; i++) log.append(body(String(i)));
    expect(log.all()).toHaveLength(500);
  });

  test("all() is a read-only view, not the backing array", () => {
    const log = createEventLog();
    log.append(body("a"));
    const view = log.all() as RigEvent[];
    view.pop();
    expect(log.all()).toHaveLength(1);
  });
});
