import { beforeAll, describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../../src/state/events.ts";
import { GUTTER, TEXT } from "../../../../src/ui/theme/spacing.ts";
import { mountApp, SID } from "../../../support/ui.tsx";

/** The alignment rule: every column keeps GUTTER blank cells inside its edge; glyphs at GUTTER, text at TEXT. */
const EVENTS: RigEventBody[] = [
  { type: "user_prompt", sessionId: SID, text: "hello there" },
  {
    type: "tool_call",
    sessionId: SID,
    toolCallId: "t1",
    title: "Read src/a.ts",
    status: "completed",
  },
  { type: "tool_call", sessionId: SID, toolCallId: "t2", title: "Edit src/a.ts", status: "failed" },
];
const WIDTH = 160;

let rows: string[] = [];
let tickerEdge = -1;
let panelEdge = -1;

/** The row holding `text`, searched from `from` rightwards; its column, or -1. */
const colOf = (row: string | undefined, text: string, from = 0) => (row ?? "").indexOf(text, from);
const rowWith = (text: string, from = 0) => rows.find((r) => r.indexOf(text, from) > -1);
/** First and last column of a run of `char` on a row, within [from, to). */
const run = (row: string | undefined, char: string, from: number, to: number) => {
  const seg = (row ?? "").slice(from, to);
  return { first: seg.indexOf(char) + from, last: seg.lastIndexOf(char) + from };
};

beforeAll(async () => {
  const { openSections, frame } = await mountApp({
    width: WIDTH,
    height: 50,
    events: EVENTS,
    layout: { panelWidth: 58, tickerWidth: 26, collapsed: [] },
  });
  // Empty sections fold on their own; earlier and notes open with body text.
  await openSections("notes");
  rows = (await frame()).split("\n");
  tickerEdge = colOf(rowWith("ticker"), "│");
  panelEdge = (rowWith("health") ?? "").lastIndexOf("│", colOf(rowWith("health"), "health"));
});

describe("fixture", () => {
  test("shows the ticker, the panel, open and folded sections and both feet", () => {
    expect(tickerEdge).toBeGreaterThan(0);
    expect(panelEdge).toBeGreaterThan(tickerEdge);
    expect(rowWith("earlier", panelEdge)).toBeDefined();
    expect(rowWith("health", panelEdge)).toBeDefined();
    expect(rowWith("Read src/a.ts")).toBeDefined();
    expect(rowWith("1UP")).toBeDefined();
    expect(rowWith("TIME", panelEdge)).toBeDefined();
  });
});

describe("panel gutter", () => {
  /** A column `offset` cells inside the panel's left edge. */
  const at = (offset: number) => panelEdge + 1 + offset;
  test("an open section: ▾ at GUTTER, name at TEXT", () => {
    const row = rows.find((r) => /earlier/.test(r.slice(panelEdge)) && !r.includes("01 "));
    expect({ mark: colOf(row, "▾", panelEdge), name: colOf(row, "earlier", panelEdge) }).toEqual({
      mark: at(GUTTER),
      name: at(TEXT),
    });
  });
  test("a folded section: ▸ at GUTTER, name at TEXT", () => {
    const row = rowWith("▸ health", panelEdge);
    expect({ mark: colOf(row, "▸", panelEdge), name: colOf(row, "health", panelEdge) }).toEqual({
      mark: at(GUTTER),
      name: at(TEXT),
    });
  });
  test("body text starts at TEXT", () => {
    expect(colOf(rowWith("01 hello there", panelEdge), "01", panelEdge)).toBe(at(TEXT));
  });
  test("foot label TIME at TEXT", () => {
    expect(colOf(rowWith("TIME", panelEdge), "TIME", panelEdge)).toBe(at(TEXT));
  });
  test("foot stripe starts at GUTTER and stops GUTTER before the right screen edge", () => {
    const row = rows.filter((r) => r.indexOf("╱", panelEdge) > -1).at(-1);
    const { first, last } = run(row, "╱", panelEdge + 1, WIDTH);
    expect({ first, last }).toEqual({ first: at(GUTTER), last: WIDTH - 1 - GUTTER });
  });
});

describe("ticker gutter", () => {
  test("title at TEXT", () => {
    expect(colOf(rowWith("ticker"), "ticker")).toBe(TEXT);
  });
  test("a tool row: glyph at GUTTER, name at TEXT", () => {
    const row = rows.find((r) => /^\s*[✓✗]/.test(r.slice(0, tickerEdge)) && r.includes("Read"));
    expect({ glyph: colOf(row, "✓"), name: colOf(row, "Read") }).toEqual({
      glyph: GUTTER,
      name: TEXT,
    });
  });
  test("foot 1UP at TEXT", () => {
    expect(colOf(rowWith("1UP"), "1UP")).toBe(TEXT);
  });
  test("foot stripe starts at GUTTER and stops GUTTER before the resize edge", () => {
    const row = rows.filter((r) => r.slice(0, tickerEdge).includes("╱")).at(-1);
    const { first, last } = run(row, "╱", 0, tickerEdge);
    expect({ first, last }).toEqual({ first: GUTTER, last: tickerEdge - 1 - GUTTER });
  });
});

describe("ticker thinking gutter", () => {
  test("a live thought: spinner at GUTTER, heading and lines at TEXT", async () => {
    const app = await mountApp({
      width: WIDTH,
      height: 50,
      events: [
        { type: "user_prompt", sessionId: SID, text: "go" },
        { type: "message_chunk", sessionId: SID, role: "thought", text: "weighing the options" },
      ],
      layout: { panelWidth: 58, tickerWidth: 26, collapsed: [] },
    });
    const lines = (await app.frame()).split("\n");
    const edge = colOf(
      lines.find((l) => l.includes("ticker")),
      "│",
    );
    const head = lines.find((l) => l.slice(0, edge).includes("thinking"));
    const body = lines.find((l) => l.slice(0, edge).includes("weighing"));
    expect({
      spinner: /[\u2800-\u28ff]/.test((head ?? "").charAt(GUTTER)) ? "spinner" : "none",
      heading: colOf(head, "thinking"),
      line: colOf(body, "weighing"),
    }).toEqual({ spinner: "spinner", heading: TEXT, line: TEXT });
  });
});

describe("HUD gutter", () => {
  test("the first label TURN at GUTTER", () => {
    expect(colOf(rowWith("TURN"), "TURN")).toBe(GUTTER);
  });
});

describe("dock window gutter", () => {
  test("chip at GUTTER, body text at TEXT, the selected option's cursor at GUTTER", async () => {
    const { log, frame } = await mountApp({ width: 100, height: 40 });
    log.append({
      type: "question",
      sessionId: SID,
      toolCallId: "q1",
      message: "Which database?",
      questions: [
        {
          fieldId: "question_0",
          header: "DB",
          text: "Which database?",
          multiSelect: false,
          choices: [
            { value: "SQLite", label: "SQLite" },
            { value: "Postgres", label: "Postgres" },
          ],
          customFieldId: "question_0_custom",
        },
      ],
    });
    const lines = (await frame()).split("\n");
    const bandRow = lines.findIndex((l) => l.includes("question · DB"));
    const band = lines[bandRow];
    const text = lines.slice(bandRow + 1).find((l) => l.includes("Which database?"));
    const picked = lines.find((l) => l.includes("1. SQLite"));
    expect({
      chip: colOf(band, " ? "),
      text: colOf(text, "Which database?"),
      cursor: colOf(picked, "›"),
      label: colOf(picked, "1. SQLite"),
    }).toEqual({ chip: GUTTER, text: TEXT, cursor: GUTTER, label: TEXT });
  });
});

describe("dock window gutter: bodies with no cursor slot", () => {
  test("the reload confirmation's text starts at TEXT, under the chip band at GUTTER", async () => {
    const app = await mountApp({ width: 100, height: 40 });
    app.log.append({ type: "user_prompt", sessionId: SID, text: "go" });
    await app.setup.mockInput.typeText("/reload");
    app.setup.mockInput.pressEnter();
    await Bun.sleep(5);
    const lines = (await app.frame()).split("\n");
    const bandRow = lines.findIndex((l) => l.includes("reload rig"));
    const body = lines.slice(bandRow + 1).find((l) => l.includes("Reload Rig?"));
    expect({
      chip: colOf(lines[bandRow], " › "),
      text: colOf(body, "Reload Rig?"),
    }).toEqual({ chip: GUTTER, text: TEXT });
  });
});

describe("thread gutter", () => {
  /** The thread column's left edge: the first cell past the ticker's resize edge. */
  const threadEdge = () => tickerEdge + 1;
  test("a tool row: glyph at thread + GUTTER, name at thread + TEXT", () => {
    const row = rowWith("Read src/a.ts", tickerEdge + 1);
    expect({
      glyph: colOf(row, "✓", threadEdge()),
      name: colOf(row, "Read src/a.ts", threadEdge()),
    }).toEqual({ glyph: threadEdge() + GUTTER, name: threadEdge() + TEXT });
  });

  test("a recap: · at GUTTER, band label and body text at TEXT", async () => {
    const app = await mountApp({
      width: WIDTH,
      height: 50,
      events: [{ type: "recap", sessionId: SID, recap: "Wiring it up.", loops: ["Fix tests"] }],
      layout: { panelWidth: 58, tickerWidth: 26, collapsed: [] },
    });
    const lines = (await app.frame()).split("\n");
    const edge =
      colOf(
        lines.find((l) => l.includes("ticker")),
        "│",
      ) + 1;
    const band = lines.find((l) => l.includes("RECAP", edge));
    const body = lines.find((l) => l.includes("Wiring it up.", edge));
    expect({
      dot: colOf(band, "·", edge),
      label: colOf(band, "RECAP", edge),
      body: colOf(body, "Wiring it up.", edge),
    }).toEqual({ dot: edge + GUTTER, label: edge + TEXT, body: edge + TEXT });
  });

  test("the start screen: heading at TEXT, a loop's ▸ at GUTTER and its text at TEXT", async () => {
    const app = await mountApp({
      width: 100,
      height: 40,
      loops: ["ship the tax fix"],
      project: "acme-api",
    });
    await Bun.sleep(10);
    const lines = (await app.frame()).split("\n");
    const loop = lines.find((l) => l.includes("ship the tax fix"));
    expect({
      project: colOf(
        lines.find((l) => l.slice(0, 40).includes("acme-api")),
        "acme-api",
      ),
      heading: colOf(
        lines.find((l) => l.includes("next up")),
        "next up",
      ),
      mark: colOf(loop, "▸"),
      text: colOf(loop, "ship the tax fix"),
    }).toEqual({ project: TEXT, heading: TEXT, mark: GUTTER, text: TEXT });
  });

  test("the command popup: title at TEXT, › at GUTTER, name at TEXT", async () => {
    const app = await mountApp({ width: 100, height: 40 });
    await app.setup.mockInput.typeText("/");
    await Bun.sleep(5);
    const lines = (await app.frame()).split("\n");
    const title = lines.find((l) => l.includes("COMMANDS"));
    const first = lines.find((l) => l.includes("›") && l.includes("/") && !l.includes("›  "));
    expect({ title: colOf(title, "COMMANDS"), mark: colOf(first, "›") }).toEqual({
      title: TEXT,
      mark: GUTTER,
    });
    expect(colOf(first, "/")).toBe(TEXT);
  });
});

describe("right gutter", () => {
  test("a long thread tool row stops GUTTER cells before the transcript's scrollbar", async () => {
    const events: RigEventBody[] = [];
    for (let i = 0; i < 30; i++) {
      events.push({ type: "user_prompt", sessionId: SID, text: `prompt ${i}` });
    }
    // Idle, so the typing bubble isn't below the row and it sits by the scrollbar's thumb.
    events.push({ type: "turn_end", sessionId: SID, stopReason: "end_turn" });
    events.push({
      type: "tool_call",
      sessionId: SID,
      toolCallId: "long",
      title: `Read ${"very/long/path/".repeat(12)}file.ts`,
      status: "completed",
    });
    const app = await mountApp({ width: 100, height: 24, events });
    const lines = (await app.frame()).split("\n");
    const row = lines.find((l) => l.includes("Read very/long")) ?? "";
    // The scrollbar is the last cell of the frame; the row's text must stop GUTTER cells short of it.
    const bar = row.length - 1;
    expect(row).toContain("...");
    expect(row.at(bar)).toMatch(/[█▀▄]/);
    expect(row.slice(0, bar).trimEnd().length).toBe(bar - GUTTER);
  });

  test("the start screen's recent-run age ends GUTTER cells from the thread's right edge", async () => {
    const when = 13_000 - 2 * 3_600_000;
    const tab = { sessionId: "s-a", earlier: [], lastActiveAt: when };
    const app = await mountApp({
      width: 100,
      height: 40,
      runs: [
        {
          run: { v: 1, id: "a", cwd: "/p", pid: 1, startedAt: when, updatedAt: when, tabs: [tab] },
          line: "Tax fix landed",
          openLoops: 0,
          tabs: [{ tab, line: "Tax fix landed", openLoops: 0, earlier: [] }],
        },
      ],
    });
    await Bun.sleep(10);
    const lines = (await app.frame()).split("\n");
    const row = lines.find((l) => l.includes("Tax fix landed")) ?? "";
    expect(row).toContain("ago");
    expect(row.trimEnd().length).toBe(100 - GUTTER);
  });
});
