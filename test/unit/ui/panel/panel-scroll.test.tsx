import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../../src/state/events.ts";
import { HUD_ROWS, mountApp, SID } from "../../../support/ui.tsx";

/** Every section expanded, so bodies are on screen. */
const OPEN = { panelWidth: 58, tickerWidth: 26, collapsed: [] };

const flagged: RigEventBody = {
  type: "tool_call",
  sessionId: SID,
  toolCallId: "t1",
  toolName: "Bash",
  kind: "execute",
  title: "Delete build output",
  status: "completed",
  rawInput: { command: "rm -rf dist" },
};

function at(frame: string, text: string): { x: number; y: number } {
  const lines = frame.split("\n");
  const y = lines.findIndex((l) => l.includes(text));
  if (y < 0) throw new Error(`"${text}" not on screen`);
  return { x: (lines[y] as string).indexOf(text) + 1, y };
}

describe("panel scrolling", () => {
  test("the wheel reaches the sections below the fold", async () => {
    const { setup, frame, openSections } = await mountApp({ layout: OPEN, height: 34 });
    // Empty sections fold on their own: open them, bottom up, so they overflow.
    const sections = ["notes", "assumptions", "agents", "risk", "earlier", "changes", "health"];
    const before = await openSections(...sections);
    expect(before).toContain("risk");
    expect(before).not.toContain("observer");
    expect(before).not.toContain("no notes yet");
    const { x, y } = at(before, "risk");
    for (let i = 0; i < 40; i++) await setup.mockMouse.scroll(x, y, "down");
    const after = await frame();
    expect(after).toContain("observer");
    // The last section's body.
    expect(after).toContain("no notes yet · /notes to add");
  });

  test("ctrl+p scrolls the selected row into view", async () => {
    const { setup, frame, walkPanelTo } = await mountApp({
      layout: OPEN,
      height: 24,
      events: [flagged],
    });
    expect(await frame()).not.toContain("› ✕");
    setup.mockInput.pressKey("p", { ctrl: true });
    expect(await walkPanelTo("✕ Deletes")).toContain("› ✕ Deletes files");
  });

  test("text stays inside the panel when the scrollbar shows", async () => {
    const { openSections } = await mountApp({
      layout: OPEN,
      // EARLIER's first row is on screen, and the sections still overflow.
      height: 30,
      events: [{ type: "user_prompt", sessionId: SID, text: "x".repeat(80) }],
    });
    // Empty sections fold on their own: open those below EARLIER so the panel overflows.
    const panel = (await openSections("notes", "assumptions", "agents", "risk"))
      .split("\n")
      .map((l) => l.slice(-58));
    expect(panel.some((l) => l.endsWith("█"))).toBe(true);
    const row = panel.find((l) => /01 xxx/.test(l)) ?? "";
    expect(row).toContain("…");
  });
});

describe("plan in the HUD", () => {
  test("a plan event shows its count in the HUD rows", async () => {
    const plan: RigEventBody = {
      type: "plan",
      sessionId: SID,
      entries: Array.from({ length: 6 }, (_, i) => ({
        content: `task ${i + 1}`,
        status: "pending" as const,
      })),
    };
    const { frame } = await mountApp({ layout: OPEN, height: 44, events: [plan] });
    const hud = (await frame()).split("\n").slice(0, HUD_ROWS).join("\n");
    expect(hud).toContain("DSGN");
    expect(hud).not.toMatch(/TODO|task 1/);
  });
});
