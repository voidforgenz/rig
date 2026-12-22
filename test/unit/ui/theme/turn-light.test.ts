import { describe, expect, test } from "bun:test";
import { createTheme } from "../../../../src/ui/theme/theme.ts";
import { turnActor, turnLightColour } from "../../../../src/ui/theme/turn-light.ts";

const s = (waiting: boolean, toolRunning: boolean, busy: boolean) => ({
  waiting,
  toolRunning,
  busy,
});

describe("turnActor", () => {
  test("waiting beats everything", () => {
    expect(turnActor(s(true, false, false))).toBe("you");
    expect(turnActor(s(true, true, true))).toBe("you");
    expect(turnActor(s(true, false, true))).toBe("you");
  });
  test("a running tool beats busy", () => {
    expect(turnActor(s(false, true, true))).toBe("tool");
    expect(turnActor(s(false, true, false))).toBe("tool");
  });
  test("busy alone is Claude", () => {
    expect(turnActor(s(false, false, true))).toBe("claude");
  });
  test("nothing going on is idle", () => {
    expect(turnActor(s(false, false, false))).toBe("idle");
  });
});

describe("turnLightColour", () => {
  test("one theme role per actor", () => {
    const t = createTheme("dark", "truecolor");
    expect(turnLightColour(t, "idle")).toBe(t.border);
    expect(turnLightColour(t, "you")).toBe(t.you);
    expect(turnLightColour(t, "tool")).toBe(t.tool);
    expect(turnLightColour(t, "claude")).toBe(t.claude);
  });
});
