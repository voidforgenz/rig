import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../../src/state/events.ts";
import { mountApp, SID } from "../../../support/ui.tsx";

const prompt = (text: string): RigEventBody => ({ type: "user_prompt", sessionId: SID, text });
const agent = (messageId: string, text: string): RigEventBody => ({
  type: "message_chunk",
  sessionId: SID,
  role: "agent",
  messageId,
  text,
});
const bash = (toolCallId: string, command: string): RigEventBody => ({
  type: "tool_call",
  sessionId: SID,
  toolCallId,
  toolName: "Bash",
  kind: "execute",
  title: "run",
  status: "completed",
  rawInput: { command },
});

const WIDTH = 160;
const PANEL = 58;
const only = (open: string) => ({
  panelWidth: PANEL,
  tickerWidth: 26,
  collapsed: [
    "health",
    "changes",
    "earlier",
    "risk",
    "agents",
    "assumptions",
    "observer",
    "notes",
  ].filter((id) => id !== open),
});
const chat = (frame: string) =>
  frame
    .split("\n")
    .map((l) => l.slice(26, WIDTH - PANEL))
    .join("\n");
const sidebar = (frame: string) =>
  frame
    .split("\n")
    .map((l) => l.slice(WIDTH - PANEL))
    .join("\n");

function at(frame: string, text: string): { x: number; y: number } {
  const lines = frame.split("\n");
  const y = lines.findIndex((l) => l.includes(text));
  if (y < 0) throw new Error(`"${text}" not on screen`);
  return { x: (lines[y] as string).indexOf(text) + 1, y };
}

describe("EARLIER rows", () => {
  test("a click scrolls the chat to that prompt", async () => {
    const events = [
      ...Array.from({ length: 4 }, (_, i) => prompt(`ask ${i}`)),
      agent("m1", Array.from({ length: 80 }, (_, i) => `reply line ${i}`).join("\n\n")),
    ];
    const { setup, frameWhere } = await mountApp({
      width: WIDTH,
      height: 40,
      events,
      layout: only("earlier"),
    });
    const before = await frameWhere((f) => chat(f).includes("reply line 79"));
    expect(chat(before)).not.toContain("ask 1");
    const row = at(before, "02 ask 1");
    expect(row.x).toBeGreaterThan(WIDTH - PANEL);
    await setup.mockMouse.click(row.x, row.y);
    const after = await frameWhere((f) => chat(f).includes("ask 1"));
    expect(chat(after)).toContain("ask 1");
  });
});

describe("sidebar rows wrap instead of clipping", () => {
  const long =
    "the staging database is safe to reset because nobody else reads from it during the weekend window";

  test("an assumption shows every word", async () => {
    const { frame } = await mountApp({
      width: WIDTH,
      height: 40,
      events: [prompt("go"), agent("m1", `Assumption: ${long}`)],
      layout: only("assumptions"),
    });
    const side = sidebar(await frame());
    expect(side).toContain("│ the staging database");
    expect(side).not.toContain("…");
    // Wrapped rows hang under the text, past the bar.
    const rows = side.split("\n");
    const first = rows.findIndex((l) => l.includes("│ the staging database"));
    const column = (rows[first] as string).indexOf("the staging");
    expect((rows[first + 1] as string).search(/[a-z]/)).toBe(column);
    const words = rows
      .slice(first, first + 4)
      .map((l) => l.replaceAll("│", "").trim())
      .join(" ");
    expect(words).toContain(long);
  });

  test("a delete's command is one row that keeps the verb and the last folder", async () => {
    const command =
      "rm -rf build/output/cache/that/is/nested/very/deeply/inside/the/project/tree/end-marker";
    const { frame } = await mountApp({
      width: WIDTH,
      height: 40,
      events: [prompt("go"), bash("t1", command)],
      layout: only("risk"),
    });
    const lines = sidebar(await frame()).split("\n");
    const row = lines.findIndex((l) => l.includes("Deletes files"));
    const subject = (i: number) => (lines[i] ?? "").split("│").at(-1)?.trim() ?? "";
    expect(subject(row + 1)).toMatch(/^rm -rf …\/.*\/end-marker$/);
    expect(subject(row + 2)).not.toMatch(/tree|end-marker/);
  });
});

describe("a delete's command line stays short", () => {
  test("a script shows only the command that deleted", async () => {
    const body = Array.from({ length: 40 }, (_, i) => `echo step-${i}`).join("\n");
    const { frame } = await mountApp({
      width: WIDTH,
      height: 60,
      events: [prompt("go"), bash("t1", `cd x\nrm -rf dist\n${body}`)],
      layout: only("risk"),
    });
    const rows = sidebar(await frame()).split("\n");
    const from = rows.findIndex((l) => l.includes("Deletes files"));
    expect(rows[from + 1]?.replace("│", "").trim()).toBe("rm -rf dist");
    expect(rows.join("\n")).not.toContain("step-0");
  });

  test("a very long command with no path is one row clipped at the end", async () => {
    const command = `rm -rf ${Array.from({ length: 60 }, (_, i) => `dir-${i}`).join(" ")}`;
    const { frame } = await mountApp({
      width: WIDTH,
      height: 60,
      events: [prompt("go"), bash("t1", command)],
      layout: only("risk"),
    });
    const rows = sidebar(await frame()).split("\n");
    const from = rows.findIndex((l) => l.includes("Deletes files"));
    const to = rows.findIndex((l) => l.includes("Sensitive area"));
    expect(to - from - 1).toBe(1);
    expect(rows[from + 1]?.split("│").at(-1)?.trim()).toMatch(/^rm -rf dir-0 .*…$/);
  });
});

describe("NOTES as markdown", () => {
  test("headings and bold draw without their markers", async () => {
    const { frameWhere } = await mountApp({
      width: WIDTH,
      height: 40,
      notes: { text: "# Where things stand\n\n- shipped **APP-105**\n- next: `APP-98`\n" },
      layout: only("notes"),
    });
    const side = sidebar(await frameWhere((f) => sidebar(f).includes("Where things stand")));
    expect(side).toContain("Where things stand");
    expect(side).not.toContain("# Where");
    expect(side).toContain("shipped APP-105");
    expect(side).not.toContain("**");
    expect(side).toContain("next: APP-98");
  });

  test("a table draws as borderless columns, a row per table row", async () => {
    const { frameWhere } = await mountApp({
      width: WIDTH,
      height: 40,
      notes: { text: "| task | state |\n|---|---|\n| APP-105 | shipped |\n| APP-98 | next |\n" },
      layout: only("notes"),
    });
    const rows = sidebar(await frameWhere((f) => sidebar(f).includes("APP-98")))
      .split("\n")
      .map((l) => l.trimEnd());
    const head = rows.findIndex((l) => l.includes("task"));
    expect(rows[head]).toMatch(/│ {4}task {5}state$/);
    expect(rows[head + 1]).toMatch(/│ {4}APP-105 {2}shipped$/);
    expect(rows[head + 2]).toMatch(/│ {4}APP-98 {3}next$/);
    expect(rows.join("\n")).not.toMatch(/[┌┬┐├┼┤└┴┘]/);
  });

  test("a wrapped bullet hangs under its text, nested ones under theirs", async () => {
    const long = "word ".repeat(16).trim();
    const { frameWhere } = await mountApp({
      width: WIDTH,
      height: 40,
      notes: { text: `- ${long}\n  - ${long}\n` },
      layout: only("notes"),
    });
    const rows = sidebar(await frameWhere((f) => sidebar(f).includes("- word"))).split("\n");
    const top = rows.findIndex((l) => l.includes("- word"));
    const col = rows[top]?.indexOf("- word") ?? -1;
    expect(rows[top + 1]?.slice(col, col + 6)).toBe("  word");
    expect(rows[top + 2]?.slice(col, col + 8)).toBe("  - word");
    expect(rows[top + 3]?.slice(col, col + 8)).toBe("    word");
  });
});
