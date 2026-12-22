import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../../src/state/events.ts";
import { GUTTER } from "../../../../src/ui/theme/spacing.ts";
import { mountApp, SID } from "../../../support/ui.tsx";

const tool = (id: string, title: string, extra: object = {}): RigEventBody =>
  ({
    type: "tool_call",
    sessionId: SID,
    toolCallId: id,
    title,
    status: "completed",
    ...extra,
  }) as RigEventBody;
const prompt = (text: string): RigEventBody => ({ type: "user_prompt", sessionId: SID, text });
const agent = (text: string, messageId: string): RigEventBody => ({
  type: "message_chunk",
  sessionId: SID,
  role: "agent",
  messageId,
  text,
});

function at(frame: string, text: string): { x: number; y: number } {
  const lines = frame.split("\n");
  const y = lines.findIndex((l) => l.includes(text));
  if (y < 0) throw new Error(`"${text}" not on screen`);
  return { x: (lines[y] as string).indexOf(text) + 1, y };
}

const turn = (...groups: string[][]): RigEventBody[] =>
  groups.flatMap((titles, g) => [
    ...titles.map((title, i) => tool(`g${g}t${i}`, title)),
    agent(`reply ${g}`, `a${g}`),
  ]);

describe("tool groups in the transcript", () => {
  test("a folded group renders one row", async () => {
    const { frame } = await mountApp({
      events: [prompt("go"), ...turn(["git push", "Read notes.md", "Write plan.md"])],
    });
    const f = await frame();
    expect(f).toContain("▸ 3 steps");
    expect(f).toContain("git push · Read notes.md · Write plan.md");
    expect(f.split("\n").filter((l) => l.includes("▸ 3 steps"))).toHaveLength(1);
  });

  test("a single tool keeps its own row", async () => {
    const { frame } = await mountApp({ events: [prompt("go"), ...turn(["git push"])] });
    const f = await frame();
    expect(f).toContain("✓ git push");
    expect(f).not.toContain("1 step");
  });

  test("a failed tool is not folded", async () => {
    const { frame } = await mountApp({
      events: [
        prompt("go"),
        tool("a", "Read one"),
        tool("b", "Run broken", { status: "failed" }),
        tool("c", "Read three"),
        agent("done", "a1"),
      ],
    });
    const f = await frame();
    expect(f).toContain("▸ 2 steps");
    expect(f).toContain("Run broken");
    expect(f).toContain("failed");
  });

  test("clicking the row unfolds only that group", async () => {
    const { setup, frame } = await mountApp({
      height: 40,
      events: [prompt("go"), ...turn(["alpha one", "alpha two"], ["beta one", "beta two"])],
    });
    const f = await frame();
    const rows = f.split("\n").filter((l) => l.includes("▸ 2 steps"));
    expect(rows).toHaveLength(2);
    const { x, y } = at(f, "alpha one");
    await setup.mockMouse.click(x, y);
    const after = await frame();
    expect(after).toContain("✓ alpha one");
    expect(after).toContain("✓ alpha two");
    expect(after).not.toContain("✓ beta one");
    expect(after.split("\n").filter((l) => l.includes("▸ 2 steps"))).toHaveLength(1);
  });

  test("a second click on an opened group's row folds it again", async () => {
    const { setup, frame } = await mountApp({
      height: 40,
      events: [prompt("go"), ...turn(["alpha one", "alpha two"])],
    });
    const f = await frame();
    const { x, y } = at(f, "alpha one");
    await setup.mockMouse.click(x, y);
    const open = await frame();
    expect(open).toContain("▾ 2 steps");
    expect(open).toContain("✓ alpha two");
    const head = at(open, "▾ 2 steps");
    await setup.mockMouse.click(head.x, head.y);
    const folded = await frame();
    expect(folded).toContain("▸ 2 steps");
    expect(folded).not.toContain("✓ alpha two");
  });

  test("a click on a tool's row opens what it did, and a second click folds it", async () => {
    const { setup, frame } = await mountApp({
      height: 40,
      events: [
        prompt("go"),
        tool("a0", "alpha one", { content: [{ type: "text", text: "BODY-A" }] }),
        agent("r", "m1"),
        tool("b0", "beta one", { content: [{ type: "text", text: "BODY-B" }] }),
        agent("r2", "m2"),
      ],
    });
    const f = await frame();
    expect(f).not.toContain("BODY-A");
    const { x, y } = at(f, "alpha one");
    await setup.mockMouse.click(x, y);
    const open = await frame();
    expect(open).toContain("BODY-A");
    expect(open).not.toContain("BODY-B");
    const again = at(open, "alpha one");
    await setup.mockMouse.click(again.x, again.y);
    expect(await frame()).not.toContain("BODY-A");
  });

  test("a click on a thought's row opens its text", async () => {
    const { setup, frame } = await mountApp({
      height: 40,
      events: [
        prompt("go"),
        {
          type: "message_chunk",
          sessionId: SID,
          role: "thought",
          messageId: "th1",
          text: "WEIGHING-IT",
        },
        agent("r", "m1"),
      ] as RigEventBody[],
    });
    const f = await frame();
    expect(f).not.toContain("WEIGHING-IT");
    const { x, y } = at(f, "thought");
    await setup.mockMouse.click(x, y);
    expect(await frame()).toContain("WEIGHING-IT");
  });

  test("ctrl+e unfolds every group and shows bodies", async () => {
    const { setup, frame } = await mountApp({
      height: 40,
      events: [
        prompt("go"),
        tool("a0", "alpha one", { content: [{ type: "text", text: "BODY-A" }] }),
        tool("a1", "alpha two"),
        agent("r", "m1"),
        tool("b0", "beta one"),
        tool("b1", "beta two"),
        agent("r2", "m2"),
      ],
    });
    expect(await frame()).not.toContain("BODY-A");
    // Ctrl+E is the input's end-of-line key; the expanded view toggles from the panel.
    setup.mockInput.pressKey("p", { ctrl: true });
    setup.mockInput.pressKey("e", { ctrl: true });
    const f = await frame();
    expect(f).toContain("✓ alpha one");
    expect(f).toContain("✓ beta two");
    expect(f).toContain("BODY-A");
    expect(f).not.toContain("▸ 2 steps");
  });

  test("jumping to a folded tool unfolds its group", async () => {
    const filler = Array.from({ length: 60 }, (_, i) => prompt(`filler ${i}`));
    const { setup, frame, walkPanelTo } = await mountApp({
      height: 50,
      events: [
        prompt("start"),
        tool("t0", "Read first"),
        tool("t1", "Delete build output", {
          toolName: "Bash",
          kind: "execute",
          rawInput: { command: "rm -rf dist" },
        }),
        agent("done", "a1"),
        ...filler,
      ],
    });
    expect(await frame()).not.toContain("Delete build output");
    setup.mockInput.pressKey("p", { ctrl: true });
    await walkPanelTo("✕ Deletes files");
    setup.mockInput.pressEnter();
    await frame();
    const f = await frame();
    expect(f).toContain("✓ Delete build output");
    expect(f).not.toContain("2 steps");
  });

  /** The transcript part of the line holding `text` (the panel sits right of the rule). */
  const rowOf = (f: string, text: string) =>
    (f.split("\n").find((l) => l.includes(text)) ?? "").split("│")[0]?.trimEnd() ?? "";

  test("long labels give way to the duration at 80 columns", async () => {
    let now = 1_000;
    const { frame, clock } = await mountApp({
      width: 80,
      now: () => now,
      logNow: (() => {
        let at = 1_000;
        return () => (at += 3_000);
      })(),
      events: [
        prompt("go"),
        ...[
          "Read a-very-long-file-name.ts",
          "Search the whole repository",
          "Edit another-long-file.ts",
        ].map((title, i) => tool(`t${i}`, title)),
        agent("done", "a1"),
      ],
    });
    now = 20_000;
    clock.advance(1_000);
    const row = rowOf(await frame(), "▸ 3 steps");
    expect(row).toMatch(/…\s+\d+s$/);
    expect(row.length).toBeLessThanOrEqual(80);
  });

  test("a long running group row keeps one ellipsis, the spinner and the clock, GUTTER short of the edge", async () => {
    let now = 5_000;
    const { frame, clock } = await mountApp({
      width: 100,
      height: 24,
      now: () => now,
      events: [
        ...Array.from({ length: 30 }, (_, i) => prompt(`prompt ${i}`)),
        tool("a", "Read one"),
        tool("b", `Run ${"a-very-long-tool-name-".repeat(8)}`, { status: "in_progress" }),
      ],
    });
    now = 13_000;
    clock.advance(1_000);
    const row = (await frame()).split("\n").find((l) => l.includes("▸ 2 steps")) ?? "";
    const bar = row.length - 1;
    expect(row).not.toContain("...");
    expect(row.match(/…/g)?.length).toBe(1);
    expect(row.slice(0, bar)).toMatch(/… [\u2800-\u28ff] \d+s {2,}$/);
    expect(row.slice(0, bar).trimEnd().length).toBe(bar - GUTTER);
  });

  test("a running group shows the spinner, the current tool and a live clock", async () => {
    let now = 5_000;
    const { frame, clock } = await mountApp({
      now: () => now,
      events: [
        prompt("go"),
        tool("a", "Read one"),
        tool("b", "Run slow", { status: "in_progress" }),
      ],
    });
    expect(rowOf(await frame(), "▸ 2 steps")).toMatch(/Run slow ⣾/);
    now = 13_000;
    clock.advance(1_000);
    const row = rowOf(await frame(), "▸ 2 steps");
    expect(row).toContain("Run slow");
    expect(row).not.toContain("Read one");
    expect(row).toContain("12s");
  });

  test("a span under a second shows no duration", async () => {
    const { frame } = await mountApp({
      now: () => 60_000,
      events: [prompt("go"), ...turn(["Read one", "Read two"])],
    });
    expect(rowOf(await frame(), "▸ 2 steps")).toMatch(/Read one · Read two$/);
  });

  test("a failed first tool shows under the group row", async () => {
    const { frame } = await mountApp({
      events: [
        prompt("go"),
        tool("a", "Run broken", { status: "failed" }),
        tool("b", "Read two"),
        tool("c", "Read three"),
        agent("done", "a1"),
      ],
    });
    const lines = (await frame()).split("\n");
    const group = lines.findIndex((l) => l.includes("▸ 2 steps"));
    const failed = lines.findIndex((l) => l.includes("Run broken"));
    expect(group).toBeGreaterThan(-1);
    expect(failed).toBe(group + 1);
  });

  test("one tool left to fold shows as its own row", async () => {
    const { frame } = await mountApp({
      events: [
        prompt("go"),
        tool("a", "Run broken", { status: "failed" }),
        tool("b", "Read two"),
        agent("done", "a1"),
      ],
    });
    const f = await frame();
    expect(f).not.toContain("step");
    expect(f).toContain("✗ Run broken");
    expect(f).toContain("✓ Read two");
  });
});
