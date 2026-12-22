import { describe, expect, test } from "bun:test";
import { initialContext, reduceContext } from "../../../src/state/context.ts";
import type { RigEventBody } from "../../../src/state/events.ts";
import { stamp } from "../../support/events.ts";

const SID = "s";
const usage: RigEventBody = { type: "usage", sessionId: SID, used: 16_384, size: 200_000 };
const size = (n: number | null): RigEventBody => ({
  type: "context_size",
  sessionId: SID,
  size: n,
});
const run = (bodies: RigEventBody[]) => stamp(bodies).reduce(reduceContext, initialContext(SID));

describe("context size from the runner preset", () => {
  test("without it, the adapter's size is used (the default profile)", () => {
    expect(run([usage])).toMatchObject({ size: 200_000, percent: 8.192 });
  });

  test("The preset's size replaces the adapter's, and is marked as the local one", () => {
    expect(run([size(32_768), usage])).toMatchObject({
      used: 16_384,
      size: 32_768,
      percent: 50,
      local: true,
    });
  });

  test("arriving after a usage update, it recomputes the percent", () => {
    expect(run([usage, size(32_768)])).toMatchObject({ size: 32_768, percent: 50 });
  });

  test("unknown: no size or percent, never the adapter's 200K; used is still kept", () => {
    const state = run([size(null), usage]);
    expect(state.used).toBe(16_384);
    expect(state.size).toBeUndefined();
    expect(state.percent).toBeUndefined();
    expect(state.local).toBe(true);
  });

  test("a usage update that arrived first is withdrawn once the size is unknown", () => {
    const state = run([usage, size(null)]);
    expect(state.size).toBeUndefined();
    expect(state.percent).toBeUndefined();
  });

  test("another session's size is ignored", () => {
    const other: RigEventBody = { type: "context_size", sessionId: "x", size: 1 };
    expect(run([other, usage])).toMatchObject({ size: 200_000 });
  });
});
