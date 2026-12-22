import { describe, expect, test } from "bun:test";
import { HANDOFF_MARKER, handoffPrompt, isHandoffPrompt } from "../../../src/state/handoff.ts";

describe("handoffPrompt", () => {
  test("without loops it starts with the marker and has no loops section", () => {
    const p = handoffPrompt([]);
    expect(p.startsWith(HANDOFF_MARKER)).toBe(true);
    expect(p).not.toContain("Open loops");
  });

  test("loops are listed with the carry-over instruction", () => {
    const p = handoffPrompt(["Fix flaky test"]);
    expect(p).toContain("Open loops from this session");
    expect(p).toContain("- Fix flaky test");
    expect(p).toContain("Carry over only the loops that still matter for the next piece of work");
  });

  test("isHandoffPrompt recognises only handoff prompts", () => {
    expect(isHandoffPrompt(handoffPrompt(["x"]))).toBe(true);
    expect(isHandoffPrompt("hello")).toBe(false);
  });
});
