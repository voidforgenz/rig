import { describe, expect, spyOn, test } from "bun:test";
import { CliRenderer, RGBA } from "@opentui/core";
import { testRender } from "@opentui/solid";
import type { JSX } from "solid-js";
import { TICKER_DEFAULT_WIDTH } from "../../../../src/persist/layout.ts";
import type { SavedTool } from "../../../../src/persist/score.ts";
import type { ToolStatus } from "../../../../src/state/events.ts";
import { buildDictionary } from "../../../../src/state/redact-dictionary.ts";
import { initialTranscript, type TranscriptItem } from "../../../../src/state/transcript.ts";
import { FOOT_ROWS } from "../../../../src/ui/input/feet.tsx";
import {
  savedTools,
  TICKER_MIN_COLUMNS,
  Ticker,
  tickerRows,
} from "../../../../src/ui/input/ticker.tsx";
import { RedactProvider } from "../../../../src/ui/redact-context.ts";
import { FRAME_MS } from "../../../../src/ui/theme/motion.ts";
import { GUTTER, MARK } from "../../../../src/ui/theme/spacing.ts";
import { createTheme } from "../../../../src/ui/theme/theme.ts";
import { ThemeContext } from "../../../../src/ui/theme/theme-context.ts";
import { YourMoveTray } from "../../../../src/ui/transcript/tray.tsx";
import { mountApp, SID } from "../../../support/ui.tsx";

const theme = createTheme("dark", "truecolor");

const tool = (id: string, title: string, status: ToolStatus): TranscriptItem => ({
  kind: "tool",
  key: `tool:${id}`,
  toolCallId: id,
  title,
  status,
  content: [],
});

const transcript = (...items: TranscriptItem[]) => ({ ...initialTranscript(SID), items });

const three = transcript(
  tool("1", "Read a.ts", "completed"),
  { kind: "notice", key: "n", message: "hi" },
  tool("2", "Edit b.ts", "failed"),
  tool("3", "Bash ls", "in_progress"),
);

describe("tickerRows", () => {
  test("tools newest first with their state and age", () => {
    const rows = tickerRows(three, 10);
    expect(rows.map((r) => [r.name, r.state, r.age])).toEqual([
      ["Bash ls", "running", 0],
      ["Edit b.ts", "failed", 1],
      ["Read a.ts", "done", 2],
    ]);
  });

  test("pending counts as running", () => {
    expect(tickerRows(transcript(tool("1", "Read", "pending")), 5)[0]?.state).toBe("running");
  });

  test("an appended text chunk keeps the previous rows; a tool's status change does not", () => {
    const first = tickerRows(three, 10);
    const chunk = { ...three, items: [...three.items, { kind: "agent", key: "a", text: "hi" }] };
    expect(tickerRows(chunk as never, 10, first)).toBe(first);
    const done = transcript(
      tool("1", "Read a.ts", "completed"),
      tool("2", "Edit b.ts", "failed"),
      tool("3", "Bash ls", "completed"),
    );
    const next = tickerRows(done, 10, first);
    expect(next).not.toBe(first);
    expect(next[0]?.state).toBe("done");
    // Rows that did not change keep their objects, so the list only redraws the changed one.
    expect(next[1]).toBe(first[1] as never);
    expect(next[2]).toBe(first[2] as never);
  });

  test("respects the limit", () => {
    expect(tickerRows(three, 2).map((r) => r.name)).toEqual(["Bash ls", "Edit b.ts"]);
  });
});

describe("Ticker", () => {
  test("draws the label and a row per tool", async () => {
    const setup = await testRender(
      () => (
        <ThemeContext.Provider value={theme}>
          <Ticker
            width={TICKER_DEFAULT_WIDTH}
            transcript={three}
            tick={0}
            height={6}
            motion={false}
          />
        </ThemeContext.Provider>
      ),
      { width: TICKER_DEFAULT_WIDTH, height: 6 },
    );
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame.split("\n")[0]).toMatch(new RegExp(`^ {${MARK}}ticker ╱{3,}`));
    expect(frame).toContain("⣾ Bash ls");
    expect(frame).toContain("✗ Edit b.ts");
    expect(frame).toContain("✓ Read a.ts");
  });
});

describe("Ticker tray slot", () => {
  const rows = (label: string, n: number) => (
    <box flexDirection="column" flexShrink={0}>
      {Array.from({ length: n }, (_, i) => (
        <text>{`${label}${i}`}</text>
      ))}
    </box>
  );
  const foot = () => (
    <box height={FOOT_ROWS} flexShrink={0}>
      <text>FOOT</text>
    </box>
  );
  const compactTray = (cursor = 0, focused = false, rows = 4) => (
    <YourMoveTray
      compact
      steps={["Run the gates: cd code && bun run test && bun run lint", "Do the visual check"]}
      cursor={cursor}
      focused={focused}
      width={TICKER_DEFAULT_WIDTH - 2 * GUTTER}
      rows={rows}
      onFocus={() => {}}
      onPick={() => {}}
    />
  );
  const draw = async (height: number, tray: () => JSX.Element, items = three) => {
    const setup = await testRender(
      () => (
        <ThemeContext.Provider value={theme}>
          <Ticker
            width={TICKER_DEFAULT_WIDTH}
            transcript={items}
            tick={0}
            height={height}
            motion={false}
            tray={tray()}
            foot={foot()}
          />
        </ThemeContext.Provider>
      ),
      { width: TICKER_DEFAULT_WIDTH, height },
    );
    await setup.renderOnce();
    return setup.captureCharFrame().split("\n");
  };

  const many = transcript(
    ...Array.from({ length: 40 }, (_, i) => tool(String(i), `Read f${i}.ts`, "completed")),
  );

  test("with many tools the tray sits directly above the foot, the tools above it", async () => {
    const lines = await draw(30, () => rows("TRAY", 4), many);
    const footRow = lines.findIndex((l) => l.includes("FOOT"));
    expect(footRow).toBe(30 - FOOT_ROWS);
    expect(lines.findLastIndex((l) => l.includes("TRAY"))).toBe(footRow - 1);
    expect(lines.findIndex((l) => l.includes("TRAY0"))).toBe(footRow - 4);
    expect(lines.join("\n")).toContain("✓ Read f39.ts");
  });

  test("with a few tools the tray still docks above the foot, the gap above it", async () => {
    const lines = await draw(
      30,
      () => rows("TRAY", 4),
      transcript(tool("1", "Read a.ts", "completed")),
    );
    const toolRow = lines.findIndex((l) => l.includes("Read a.ts"));
    expect(toolRow).toBe(1);
    const footRow = lines.findIndex((l) => l.includes("FOOT"));
    expect(footRow).toBe(30 - FOOT_ROWS);
    expect(lines.findIndex((l) => l.includes("TRAY0"))).toBe(footRow - 4);
    expect(lines[toolRow + 1]?.trim()).toBe("");
  });

  test("short of rows, the tools give way first, oldest first", async () => {
    // The heading and one tool row fit over the tray's 4.
    const lines = await draw(FOOT_ROWS + 6, () => rows("TRAY", 4));
    const all = lines.join("\n");
    expect(all).toContain("ticker");
    expect(all).toContain("Bash ls");
    expect(all).not.toContain("Read a.ts");
    expect(all).toContain("TRAY3");
    expect(all).toContain("FOOT");
  });

  test("shorter still, the tools are gone and the tray keeps its band", async () => {
    // The column's gutters leave 16 cells of step text, so the first step wraps to four rows.
    const lines = await draw(FOOT_ROWS + 5, () => compactTray(0, false, 5));
    const all = lines.join("\n");
    expect(all).not.toContain("Bash ls");
    expect(lines[0]).toMatch(/›\s+your move/);
    // Unfocused, the steps show from the first; the second is past the column's rows.
    expect(lines[1]?.trim()).toBe("1 Run the gates:");
    expect(all).toContain("run lint");
    expect(all).not.toContain("visual");
    expect(all).not.toContain("…");
    expect(lines[5]).toContain("FOOT");
  });

  test("shorter still, the lit step stays visible: earlier steps give way to a … row", async () => {
    let lines = await draw(FOOT_ROWS + 4, () => compactTray(1, true));
    let all = lines.join("\n");
    // The windowed tray takes 4 rows: the band, the … row and the step's two wrapped rows.
    const band = lines.findIndex((l) => /›\s+your move\s+2\/2/.test(l));
    expect(band).toBeGreaterThan(-1);
    expect(lines[band + 1]?.trim()).toBe("…");
    expect(lines[band + 2]?.trim()).toBe("2 Do the visual");
    expect(lines[band + 3]?.trim()).toBe("check");
    expect(lines[band + 4]).toContain("FOOT");
    expect(all).not.toContain("Run the gates");
    lines = await draw(FOOT_ROWS + 4, () => compactTray(0, true));
    all = lines.join("\n");
    expect(lines[1]?.trim()).toBe("1 Run the gates:");
    expect(all).not.toContain("…");
  });

  test("with no tools, the tray takes the scanner lane's place", async () => {
    const lines = await draw(30, () => compactTray(), transcript());
    const all = lines.join("\n");
    expect(all).toMatch(/›\s+your move/);
    expect(lines.slice(1).join("\n")).not.toContain("╱");
    expect(all).not.toContain("INSERT PROMPT");
  });
});

describe("Ticker empty state", () => {
  const empty = transcript();
  const SAVED: SavedTool[] = [
    { name: "Edit", detail: "src/a.ts", detailKind: "path", command: false, state: "done" },
    { name: "pnpm test", command: true, state: "failed" },
  ];
  const mount = async (opts: {
    tick?: number;
    motion?: boolean;
    height?: number;
    saved?: SavedTool[];
    width?: number;
  }) => {
    const width = opts.width ?? TICKER_DEFAULT_WIDTH;
    const height = opts.height ?? 30;
    const setup = await testRender(
      () => (
        <ThemeContext.Provider value={theme}>
          <Ticker
            width={width}
            transcript={empty}
            tick={opts.tick ?? 0}
            height={height}
            motion={opts.motion ?? false}
            {...(opts.saved ? { saved: opts.saved } : {})}
          />
        </ThemeContext.Provider>
      ),
      { width, height },
    );
    await setup.renderOnce();
    return setup;
  };
  const draw = async (opts: Parameters<typeof mount>[0] = {}) =>
    (await mount(opts)).captureCharFrame().split("\n");

  test("no lane: a blank row, INSERT PROMPT left-aligned, a blank row, then the hint", async () => {
    const lines = await draw();
    expect(lines[0]).toMatch(new RegExp(`^ {${MARK}}ticker ╱+`));
    expect(lines[1]?.trim()).toBe("");
    expect(lines[2]).toBe(`${" ".repeat(MARK)}INSERT PROMPT`.padEnd(TICKER_DEFAULT_WIDTH));
    expect(lines[3]?.trim()).toBe("");
    expect(lines[4]?.trim()).toBe("tools show up here");
    expect(lines.join("\n")).not.toMatch(/██/);
    expect(lines.slice(1).join("\n")).not.toContain("╱");
  });

  test("with motion INSERT PROMPT blinks every 7 frames", async () => {
    expect((await draw({ tick: 0, motion: true }))[2]).toContain("INSERT PROMPT");
    const off = await draw({ tick: 7, motion: true });
    expect(off[2]?.trim()).toBe("");
    expect(off[4]).toContain("tools show up here");
  });

  test("INSERT PROMPT is bold in the tool colour, the hint subtle", async () => {
    const spans = (await mount({})).captureSpans().lines;
    const find = (row: number, text: string) =>
      spans[row]?.spans.find((x) => x.text.includes(text));
    expect(find(2, "INSERT")?.fg.toInts()).toEqual(RGBA.fromHex(theme.tool).toInts());
    expect(find(4, "tools show")?.fg.toInts()).toEqual(RGBA.fromHex(theme.subtle).toInts());
  });

  test("saved rows list under last session, dimmed, glyph and name muted, detail subtle", async () => {
    const setup = await mount({ saved: SAVED });
    const lines = setup.captureCharFrame().split("\n");
    expect(lines[2]).toContain("INSERT PROMPT");
    expect(lines[3]?.trim()).toBe("");
    expect(lines[4]?.trim()).toBe("last session");
    expect(lines[5]).toContain("✓ Edit");
    expect(lines[5]).toContain("src/a.ts");
    expect(lines[6]).toContain("✗ pnpm test");
    expect(lines.join("\n")).not.toContain("tools show up here");
    const spans = setup.captureSpans().lines;
    const find = (row: number, text: string) =>
      spans[row]?.spans.find((x) => x.text.includes(text));
    const ints = (hex: string) => RGBA.fromHex(hex).toInts();
    expect(find(4, "last session")?.fg.toInts()).toEqual(ints(theme.subtle));
    expect(find(5, "✓ Edit")?.fg.toInts()).toEqual(ints(theme.muted));
    expect(find(5, "src/a.ts")?.fg.toInts()).toEqual(ints(theme.subtle));
    expect(find(6, "✗ pnpm")?.fg.toInts()).toEqual(ints(theme.muted));
  });

  test("saved rows are clipped to the column", async () => {
    const lines = await draw({
      saved: [{ name: "Edit", detail: "x".repeat(80), command: false, state: "done" }],
    });
    expect(lines[5]?.length).toBeLessThanOrEqual(TICKER_DEFAULT_WIDTH);
    expect(lines[5]).toContain("✓ Edit");
  });

  test("saved rows are masked like live rows", async () => {
    const dictionary = buildDictionary({
      home: "/Users/tess",
      username: "tess",
      hostname: "tess-mbp.local",
      cwd: "/Users/tess/app",
      projectRoot: "/Users/tess/app",
      identity: { name: "Tess Okafor", email: "tess@okafor.dev", remotes: [] },
    });
    const setup = await testRender(
      () => (
        <ThemeContext.Provider value={theme}>
          <RedactProvider
            state={() => ({ on: true, switches: ["me", "secrets"] })}
            dictionary={() => dictionary}
          >
            <Ticker
              width={TICKER_DEFAULT_WIDTH + 20}
              transcript={empty}
              tick={0}
              height={30}
              motion={false}
              saved={[
                {
                  name: "Edit",
                  detail: "/Users/tess/app/a.ts",
                  detailKind: "path",
                  command: false,
                  state: "done",
                },
                {
                  name: "curl -H sk-ant-api03-Zq9xV7mK2pL4wR8tY6uB3nC1 api",
                  command: true,
                  state: "done",
                },
              ]}
            />
          </RedactProvider>
        </ThemeContext.Provider>
      ),
      { width: TICKER_DEFAULT_WIDTH + 20, height: 30 },
    );
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("✓ Edit");
    expect(frame).not.toContain("tess");
    expect(frame).not.toContain("Zq9xV7");
  });

  test("a short column keeps the prompt and drops what does not fit", async () => {
    const lines = await draw({ height: 4, saved: SAVED });
    expect(lines.join("\n")).toContain("INSERT PROMPT");
  });

  test("a tool removes it", async () => {
    const setup = await testRender(
      () => (
        <ThemeContext.Provider value={theme}>
          <Ticker
            width={TICKER_DEFAULT_WIDTH}
            transcript={three}
            tick={0}
            height={30}
            motion={false}
            saved={SAVED}
          />
        </ThemeContext.Provider>
      ),
      { width: TICKER_DEFAULT_WIDTH, height: 30 },
    );
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).not.toContain("INSERT PROMPT");
    expect(frame).not.toContain("last session");
  });
});

describe("savedTools", () => {
  test("the newest 6 finished tools, newest first, running skipped", () => {
    const items = Array.from({ length: 8 }, (_, i) => tool(String(i), `Read ${i}`, "completed"));
    const tr = transcript(...items, tool("run", "Bash ls", "in_progress"));
    const rows = savedTools(tr);
    expect(rows.map((r) => r.name)).toEqual([
      "Read 7",
      "Read 6",
      "Read 5",
      "Read 4",
      "Read 3",
      "Read 2",
    ]);
    expect(rows[0]).toEqual({ name: "Read 7", command: false, state: "done" });
    expect(savedTools(transcript(tool("1", "Edit b.ts", "failed")))[0]?.state).toBe("failed");
  });
});

describe("ticker in the app", () => {
  const events = [
    { type: "tool_call", sessionId: SID, toolCallId: "1", title: "Read a.ts", status: "completed" },
  ] as never;

  test("shows from the minimum columns, at the start of the body", async () => {
    const { frame } = await mountApp({ width: TICKER_MIN_COLUMNS + 20, height: 30, events });
    const lines = (await frame()).split("\n");
    expect(lines.some((l) => /^ *ticker ╱/.test(l))).toBe(true);
  });

  /** The fps of every animation tick the app registers while mounting (renderer ticks aren't driven in tests). */
  const rates = async (opts: Parameters<typeof mountApp>[0]) => {
    const seen: number[] = [];
    const spy = spyOn(CliRenderer.prototype, "onAnimationTick").mockImplementation(((
      fps: number,
    ) => {
      seen.push(fps);
      return () => {};
    }) as never);
    try {
      await mountApp(opts);
    } finally {
      spy.mockRestore();
    }
    return seen;
  };
  const FAST = 1000 / FRAME_MS;

  test("with motion, an idle fresh session ticks at the frame rate for the scanner", async () => {
    expect(await rates({ width: 160, height: 30, motion: true })).toContain(FAST);
  });

  test("not without motion, below the minimum, or once a tool ran", async () => {
    for (const opts of [
      { width: 160, height: 30, motion: false },
      { width: TICKER_MIN_COLUMNS - 1, height: 30, motion: true },
      { width: 160, height: 30, motion: true, events },
    ]) {
      expect(await rates({ ...opts })).not.toContain(FAST);
    }
  });

  test("with motion, a tray and no tools yet don't tick at the frame rate for a lane not drawn", async () => {
    const reply = "Done.\n\nYour move:\n1. Run `rig` here\n2. Quit the app";
    const finished = [
      { type: "user_prompt", sessionId: SID, text: "go" },
      { type: "message_chunk", sessionId: SID, role: "agent", messageId: "a1", text: reply },
      { type: "turn_end", sessionId: SID, stopReason: "end_turn" },
    ] as never;
    expect(await rates({ width: 160, height: 40, motion: true, events: finished })).not.toContain(
      FAST,
    );
  });

  test("a fresh session with nothing for the panel foot's TIME to time doesn't tick each second", async () => {
    expect(await rates({ width: 180, height: 40, motion: false })).not.toContain(1);
  });

  test("hidden below the minimum", async () => {
    const { frame } = await mountApp({ width: TICKER_MIN_COLUMNS - 1, height: 30, events });
    expect(await frame()).not.toMatch(/ticker ╱/);
  });

  test("the input is as wide as the thread: its prompt starts past the ticker, short of the panel", async () => {
    const { frame } = await mountApp({ width: 160, height: 30, events });
    const lines = (await frame()).split("\n");
    const prompt = lines.find((l) => l.includes("Ask Claude"));
    const start = [...(prompt ?? "")].indexOf("›");
    expect(start).toBeGreaterThan(-1);
    // The ticker's 26 columns and its edge, the strip's 2, the block's 2.
    expect(start).toBe(31);
    // The panel's left border sits at column 160 - 58; nothing of the input row is drawn past it.
    expect([...(prompt ?? "")].indexOf("│", start)).toBeGreaterThan(start);
  });

  test("the ticker's rows run down to its foot, which sits beside the input's rows", async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      type: "tool_call",
      sessionId: SID,
      toolCallId: `t${i}`,
      title: `Read file${i}.ts`,
      status: "completed",
    })) as never;
    const { frame } = await mountApp({ width: 160, height: 30, events: many });
    const lines = (await frame()).split("\n");
    const promptRow = lines.findIndex((l) => l.includes("Ask Claude"));
    const rows = lines.map((l, i) => (/^ {2}[✓✗]/.test(l) ? i : -1)).filter((i) => i > -1);
    expect(rows.length).toBeGreaterThan(5);
    // The foot's box opens on the input block's top row, one above the prompt; the rows end over it.
    expect(Math.max(...rows)).toBe(promptRow - 2);
    expect(lines.findIndex((l) => l.includes("1UP"))).toBe(promptRow);
  });

  test("below the minimum the prompt row starts at the strip's 2 and the block's 2", async () => {
    const { frame } = await mountApp({ width: TICKER_MIN_COLUMNS - 1, height: 30, events });
    const prompt = (await frame()).split("\n").find((l) => l.includes("Ask Claude")) ?? "";
    expect([...prompt].indexOf("›")).toBe(4);
  });
});
