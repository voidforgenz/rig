import { describe, expect, test } from "bun:test";
import { SyntaxStyle } from "@opentui/core";
import { testRender, useRenderer } from "@opentui/solid";
import { initialObserver } from "../../../../src/state/observer.ts";
import type { SubagentEntry } from "../../../../src/state/subagents.ts";
import { initialTranscript } from "../../../../src/state/transcript.ts";
import { Panel } from "../../../../src/ui/panel/panel.tsx";
import type { PanelProps } from "../../../../src/ui/panel/props.ts";
import { GUTTER } from "../../../../src/ui/theme/spacing.ts";
import { createTheme } from "../../../../src/ui/theme/theme.ts";
import { ThemeContext } from "../../../../src/ui/theme/theme-context.ts";

const entry = (id: string, over: Partial<SubagentEntry>): SubagentEntry => ({
  sessionId: id,
  status: "running",
  startedAt: 0,
  transcript: initialTranscript(id),
  ...over,
});

type Props = Omit<PanelProps, "syntax">;

const props = (over: Partial<Props>): Props => ({
  subagents: { mainSessionId: "m", byId: {}, order: [] },
  context: { sessionId: "m" },
  waiting: [],
  windowFocused: false,
  project: "acme-api",
  risk: [],
  health: { metrics: undefined, signals: [], boot: [] },
  observer: initialObserver("m"),
  assumptions: [],
  observerBand: () => "waiting",
  changes: [],
  turns: [],
  notes: { text: "" },
  collapsed: [],
  tick: 0,
  now: 200_000,
  ...over,
});

const theme = createTheme("dark", "truecolor");

async function mount(width: number, p: Props) {
  const setup = await testRender(
    () => (
      <ThemeContext.Provider value={theme}>
        <Panel
          {...p}
          syntax={SyntaxStyle.fromStyles({}, useRenderer().nativeScene)}
          width={width}
        />
      </ThemeContext.Provider>
    ),
    { width, height: 60 },
  );
  await setup.renderOnce();
  return setup;
}

async function render(width: number, p: Props) {
  return (await mount(width, p)).captureCharFrame();
}

const hex = (c?: { buffer: ArrayLike<number> }) =>
  c ? `#${[0, 1, 2].map((i) => (c.buffer[i] ?? 0).toString(16).padStart(2, "0")).join("")}` : "";

describe("Panel, rendered directly", () => {
  test("agent rows with a long type and a long failed time stay inside the inner width", async () => {
    const width = 38;
    const a = entry("a", { agentType: "code-reviewer", status: "failed", endedAt: 65_000 });
    const b = entry("b", { agentType: "explore", status: "done", endedAt: 30_000 });
    const frame = await render(
      width,
      props({ subagents: { mainSessionId: "m", byId: { a, b }, order: ["a", "b"] } }),
    );
    const rows = frame.split("\n");
    const at = rows.findIndex((l) => l.includes("code-rev"));
    expect(rows[at + 1]).toContain("failed 1m 05s");
    // The right gutter and the scrollbar column stay clear: content ends by width - 1 - GUTTER.
    for (const l of rows.filter((l) => /▰{3}/.test(l))) {
      expect(l.trimEnd().length).toBeLessThanOrEqual(width - 1 - GUTTER);
    }
    expect(rows[at]).toMatch(/▰{10}/);
  });

  test("health metrics, the failing row included, clip at the text width", async () => {
    const width = 38;
    const metrics = {
      running: false,
      turnMs: 12_000,
      toolCalls: 3,
      maxEdits: { path: "src/a-very-long-file-name-indeed.ts", count: 2 },
      failedCommands: 1_234_567,
      failedTests: 7_654_321,
      sinceUserMs: 12_000,
    };
    const frame = await render(
      width,
      props({ health: { metrics, signals: [], boot: [] }, collapsed: [], opened: ["health"] }),
    );
    const rows = frame.split("\n");
    const labelled = ["turn", "tool calls", "max edits", "failing", "last message"].map((label) =>
      rows.find((l) => l.trimStart().startsWith(label)),
    );
    // Right gutter and scrollbar column stay clear: text ends by width - 1 - GUTTER.
    for (const l of labelled) {
      expect(l).toBeDefined();
      expect((l ?? "").trimEnd().length).toBeLessThanOrEqual(width - 1 - GUTTER);
    }
    // Every metric clips at the same column.
    const ends = labelled.slice(2, 4).map((l) => (l ?? "").trimEnd().length);
    expect(ends[0]).toBe(ends[1]);
  });

  test("section names keep their owner colour, WAITING or not", async () => {
    const nameColours = async (p: Props) => {
      const spans = (await mount(58, p)).captureSpans().lines.flatMap((l) => l.spans);
      return Object.fromEntries(
        ["changes", "earlier", "observer", "notes"].map((n) => [
          n,
          hex(spans.find((s) => s.text === n)?.fg),
        ]),
      );
    };
    const expected = {
      changes: theme.claude,
      earlier: theme.you,
      observer: theme.fg,
      notes: theme.you,
    };
    expect(await nameColours(props({}))).toEqual(expected);
    const request = {
      kind: "question" as const,
      sessionId: "m",
      toolCallId: "q",
      title: "Which one?",
      at: 0,
      seq: 1,
    };
    expect(
      await nameColours(props({ waiting: [{ tab: "1 claude", request, here: true }] })),
    ).toEqual(expected);
  });

  test("a long section key truncates inside the panel and the name stays whole", async () => {
    const width = 38;
    const running = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [`r${i}`, entry(`r${i}`, { agentType: "explore" })]),
    );
    const done = Object.fromEntries(
      Array.from({ length: 15 }, (_, i) => [
        `d${i}`,
        entry(`d${i}`, { agentType: "explore", status: "done", endedAt: 199_000 }),
      ]),
    );
    const byId = { ...running, ...done };
    const frame = await render(
      width,
      props({
        subagents: { mainSessionId: "m", byId, order: Object.keys(byId) },
      }),
    );
    const rows = frame.split("\n");
    const title = rows.find((l) => l.startsWith(`${" ".repeat(GUTTER)}▾ agents`));
    expect(title).toBeDefined();
    expect((title ?? "").trimEnd().length).toBeLessThanOrEqual(width - 2);
    for (const l of rows) expect(Bun.stringWidth(l.trimEnd())).toBeLessThanOrEqual(width);
  });
});
