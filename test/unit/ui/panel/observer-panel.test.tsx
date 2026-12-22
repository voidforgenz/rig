import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../../src/state/events.ts";
import { FAKE_RUNNER_KEY, READY } from "../../../support/fake-runner.ts";
import { HUD_ROWS, mountApp, SID } from "../../../support/ui.tsx";

/** Every section expanded, so bodies are on screen. */
const OPEN = { panelWidth: 58, tickerWidth: 26, collapsed: [] };

/** The panel column of each row (the panel is the right-most 37 columns). */
const panelOf = (frame: string) => frame.split("\n").map((l) => l.slice(-47));
/** The panel's rows below the HUD, which also shows a todo strip. */
const sidebar = (frame: string) =>
  frame
    .split("\n")
    .slice(HUD_ROWS)
    .map((l) => l.slice(-58));
/** The observer section: its band row, then the rows to the next band. */
const observerRows = (frame: string) => {
  const rows = sidebar(frame);
  const at = rows.findIndex((l) => /│ +[▸▾] observer /.test(l));
  return { at, rows: rows.slice(at) };
};
/** A sidebar row with nothing in it but the panel edge. */
const blank = (row: string | undefined) => (row ?? "").replace("│", "").trim() === "";
// Tall enough for every open section, HEALTH's six checks included.
const WIDE = { width: 200, layout: OPEN, height: 70 };

const result = (
  extra: Partial<Extract<RigEventBody, { type: "observer_result" }>> = {},
): RigEventBody => ({
  type: "observer_result",
  sessionId: SID,
  model: "qwen3:4b",
  overview: "Fixing the login redirect.",
  assumptions: [],
  summaries: {},
  ...extra,
});
const agent = (messageId: string, text: string): RigEventBody => ({
  type: "message_chunk",
  sessionId: SID,
  role: "agent",
  messageId,
  text,
});
const prompt = (text: string): RigEventBody => ({ type: "user_prompt", sessionId: SID, text });

function hex(rgba: { buffer: ArrayLike<number> } | undefined): string | undefined {
  const b = rgba?.buffer;
  if (!b) return undefined;
  return `#${[b[0], b[1], b[2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`;
}

describe("observer section", () => {
  test("sits directly before notes", async () => {
    const { frame } = await mountApp(WIDE);
    const rows = sidebar(await frame());
    // The band's row: HEALTH's notes check ends in `/notes`.
    const at = (name: string) => rows.findIndex((l) => new RegExp(`│ +[▸▾] ${name} `).test(l));
    expect(at("assumptions")).toBeGreaterThan(-1);
    expect(at("observer")).toBeGreaterThan(at("assumptions"));
    expect(at("observer")).toBeLessThan(at("notes"));
  });

  test("with a ready runner and no run yet, the key says waiting", async () => {
    const { frame } = await mountApp(WIDE);
    expect(observerRows(await frame()).rows[0]).toMatch(/observer [ ╱]*waiting/);
  });

  test("off: no overview and no runner is one caption, observer off", async () => {
    const { openSections } = await mountApp({ ...WIDE, noRunner: true });
    const { rows } = observerRows(await openSections("observer"));
    expect(rows[2]).toContain("observer off");
    expect(blank(rows[3])).toBe(true);
  });

  test("a result shows the model and its age in the key, the overview below", async () => {
    const { frame } = await mountApp({ ...WIDE, events: [result()] });
    const { rows } = observerRows(await frame());
    expect(rows[0]).toContain("qwen3:4b · 12s");
    expect(rows[2]).toContain("Fixing the login redirect.");
  });

  test("the overview wraps by word to at most four rows", async () => {
    const long = Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ");
    const { frame } = await mountApp({ ...WIDE, events: [result({ overview: long })] });
    const { rows } = observerRows(await frame());
    expect(rows[2]).toContain("word0");
    expect(rows[5]).toContain("word");
    expect(blank(rows[6])).toBe(true);
    expect(rows.slice(2, 6).some(blank)).toBe(false);
  });

  test("a result shows the model's display name, not its id", async () => {
    const { frame } = await mountApp({
      ...WIDE,
      events: [result({ model: "acme/Tiny-Coder-GGUF:Q4_K_M" })],
    });
    expect(observerRows(await frame()).rows[0]).toContain("Tiny-Coder · 12s");
  });

  test("retrying and paused show in the key; the last overview stays", async () => {
    for (const status of ["retrying", "paused"] as const) {
      const { frame } = await mountApp({
        ...WIDE,
        events: [result(), { type: "observer_status", model: "qwen3:4b", status }],
      });
      const { rows } = observerRows(await frame());
      expect(rows[0]).toContain(status);
      expect(rows[2]).toContain("Fixing the login redirect.");
    }
  });

  test("the runner's phase comes first: downloading with a percentage, starting, stopped with why", async () => {
    const m = await mountApp({
      ...WIDE,
      events: [result(), { type: "observer_status", model: "qwen3:4b", status: "retrying" }],
      runner: { phase: "downloading", what: "Tiny-Coder", percent: 34 },
    });
    const keyOf = async () => observerRows(await m.frame()).rows[0] ?? "";
    expect(await keyOf()).toContain("downloading Tiny-Coder 34%");
    m.setRunner({ phase: "starting" });
    expect(await keyOf()).toContain("starting");
    m.setRunner({ phase: "stopped", reason: "port in use" });
    expect(await keyOf()).toContain("stopped: port in use");
    m.setRunner(READY);
    expect(await keyOf()).toContain("retrying");
  });

  test("never shows the server key", async () => {
    const { frame } = await mountApp({ ...WIDE, runner: READY });
    expect(await frame()).not.toContain(FAKE_RUNNER_KEY);
  });

  test("a subagent's row uses the observer's summary over its last tool title", async () => {
    const { frame } = await mountApp({
      layout: OPEN,
      height: 50,
      events: [
        {
          type: "subagent",
          sessionId: SID,
          childSessionId: "c1",
          agentType: "Explore",
          state: "running",
        },
        {
          type: "tool_call",
          sessionId: "c1",
          toolCallId: "t1",
          title: "Read a.ts",
          status: "completed",
        },
        result({ summaries: { c1: "mapping the auth flow" } }),
      ],
    });
    const panel = panelOf(await frame()).join("\n");
    expect(panel).toContain("mapping the auth flow");
    expect(panel).not.toContain("Read a.ts");
  });
});

/** A `panelOf` row (past the panel's edge) without its scrollbar, trimmed. */
const bare = (row: string | undefined) => (row ?? "").replace(/[█▀▄]\s*$/, "").trim();

describe("ASSUMPTIONS section (receipts)", () => {
  test("an observer guess quotes its source; Claude's own line has a bar and no quote", async () => {
    const { frame } = await mountApp({
      layout: OPEN,
      height: 60,
      events: [
        prompt("go"),
        agent("msg_1", "Sessions live in Redis today.\nAssumption: the API is REST"),
        result({ assumptions: [{ text: "Redis holds sessions", cites: ["msg_1"] }] }),
      ],
    });
    const panel = panelOf(await frame());
    const at = panel.findIndex((l) => /assumptions[ ╱]/.test(l));
    expect(panel[at]).toMatch(/assumptions[ ╱]+2 open/);
    const body = panel.slice(at + 2, at + 8).map(bare);
    expect(body[0]).toBe("Redis holds sessions");
    expect(body[1]).toBe("│ Sessions live in Redis today.");
    // A short row clips the label, never the age.
    expect(body[2]).toMatch(/^observer, from Claude's m.*· \d+s ago$/);
    expect(body[3]).toBe("");
    expect(body[4]).toBe("│ the API is REST");
    expect(body[5]).toMatch(/^stated by Claude · \d+s ago$/);
  });

  test("bars are green for the observer's quote and for Claude's own line", async () => {
    const { setup, frame, theme } = await mountApp({
      layout: OPEN,
      height: 60,
      events: [
        prompt("go"),
        agent("msg_1", "Sessions live in Redis today.\nAssumption: the API is REST"),
        result({ assumptions: [{ text: "Redis holds sessions", cites: ["msg_1"] }] }),
      ],
    });
    const rows = (await frame()).split("\n");
    const lines = setup.captureSpans().lines;
    const barFgs = (text: string) => {
      // The panel's row, not the chat's copy of the same message.
      const y = rows.findIndex((l) => l.slice(-47).includes(text));
      return (lines[y]?.spans ?? []).filter((s) => s.text.includes("│")).map((s) => hex(s.fg));
    };
    expect(barFgs("Sessions live in Redis today.")).toContain(theme.claude);
    expect(barFgs("Sessions live in Redis today.")).not.toContain(theme.you);
    expect(barFgs("the API is REST")).toContain(theme.claude);
    expect(barFgs("the API is REST")).not.toContain(theme.you);
  });

  test("two show folded with a count; a click opens the rest and saves it", async () => {
    const text = Array.from({ length: 4 }, (_, i) => `Assumption: a${i}`).join("\n");
    const { setup, frame, savedLayouts } = await mountApp({
      layout: OPEN,
      height: 70,
      events: [agent("msg_1", text)],
    });
    const folded = panelOf(await frame()).join("\n");
    expect(folded).toContain("│ a3");
    expect(folded).toContain("│ a2");
    expect(folded).not.toContain("│ a1");
    expect(folded).toContain("▸ 2 more");

    const rows = (await frame()).split("\n");
    const y = rows.findIndex((l) => l.includes("▸ 2 more"));
    await setup.mockMouse.click((rows[y] as string).indexOf("▸ 2 more") + 1, y);
    const open = panelOf(await frame()).join("\n");
    expect(open).toContain("│ a1");
    expect(open).toContain("│ a0");
    expect(open).toContain("▾ show fewer");
    expect(savedLayouts.at(-1)?.expanded).toEqual(["assumptions"]);
  });

  test("a saved open list starts open; enter on show fewer folds it", async () => {
    const text = Array.from({ length: 3 }, (_, i) => `Assumption: a${i}`).join("\n");
    const { setup, frame, walkPanelTo, savedLayouts } = await mountApp({
      layout: { ...OPEN, expanded: ["assumptions"] },
      height: 70,
      events: [agent("msg_1", text)],
    });
    expect(panelOf(await frame()).join("\n")).toContain("│ a0");
    setup.mockInput.pressKey("p", { ctrl: true });
    expect(await walkPanelTo("▾ show fewer")).toContain("› ▾ show fewer");
    setup.mockInput.pressEnter();
    const folded = panelOf(await frame()).join("\n");
    expect(folded).not.toContain("│ a0");
    expect(folded).toContain("▸ 1 more");
    expect(savedLayouts.at(-1)?.expanded).toBeUndefined();
  });

  test("ctrl+p reaches assumptions; enter scrolls to the cited message", async () => {
    const filler = Array.from({ length: 60 }, (_, i) => prompt(`filler ${i}`));
    const { setup, frame, frameWhere, walkPanelTo } = await mountApp({
      layout: OPEN,
      height: 60,
      events: [
        prompt("start"),
        agent("msg_1", "Cited reply here.\nAssumption: port 5432"),
        ...filler,
      ],
    });
    expect(await frame()).not.toContain("Cited reply here.");
    setup.mockInput.pressKey("p", { ctrl: true });
    expect(await walkPanelTo("│ port 5432")).toContain("› │ port 5432");
    setup.mockInput.pressEnter();
    // Markdown rows are parsed off the render clock.
    expect(await frameWhere((f) => f.includes("Cited reply here."))).toContain("Cited reply here.");
  });
});
