import { describe, expect, test } from "bun:test";
import type { CapturedFrame, SyntaxStyle } from "@opentui/core";
import type { HealthMetrics } from "../../../../src/detectors/health.ts";
import type { RiskFlag } from "../../../../src/detectors/risk.ts";
import { DEFAULT_LAYOUT, type SectionId } from "../../../../src/persist/layout.ts";
import type { RigEventBody } from "../../../../src/state/events.ts";
import { initialObserver } from "../../../../src/state/observer.ts";
import { initialTranscript } from "../../../../src/state/transcript.ts";
import { foldedSections, panelNav, SECTION_ORDER } from "../../../../src/ui/panel/nav.ts";
import type { PanelProps } from "../../../../src/ui/panel/props.ts";
import { autoFoldedSections, SECTIONS } from "../../../../src/ui/panel/sections/index.ts";
import { HUD_ROWS, mountApp, permission, SID } from "../../../support/ui.tsx";

const OPEN = { panelWidth: 58, tickerWidth: 26, collapsed: [] };
const HOUR = 3_600_000;

function hex(rgba: { buffer: ArrayLike<number> } | undefined): string | undefined {
  const b = rgba?.buffer;
  if (!b) return undefined;
  return `#${[b[0], b[1], b[2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`;
}

const bash = (toolCallId: string, title: string, command: string): RigEventBody => ({
  type: "tool_call",
  sessionId: SID,
  toolCallId,
  toolName: "Bash",
  kind: "execute",
  title,
  status: "completed",
  rawInput: { command },
});

const prompt = (text: string): RigEventBody => ({ type: "user_prompt", sessionId: SID, text });

const edit = (id: string, oldText: string, newText: string): RigEventBody => ({
  type: "tool_call",
  sessionId: SID,
  toolCallId: id,
  title: "Edit a.ts",
  status: "completed",
  content: [{ type: "diff", path: "src/a.ts", oldText, newText }],
});

/** Column and row of `text` on screen, for a click. */
function at(frame: string, text: string) {
  const lines = frame.split("\n");
  const y = lines.findIndex((l, i) => i >= HUD_ROWS && l.includes(text));
  return { x: (lines[y] ?? "").indexOf(text), y };
}

describe("panel sections", () => {
  test("sections run WAITING, HEALTH, CHANGES, EARLIER, RISK, AGENTS, ASSUMPTIONS, OBSERVER, NOTES", async () => {
    const { frame, log } = await mountApp({ height: 70, layout: OPEN });
    log.append(permission());
    const rows = (await frame()).split("\n");
    // Each title band's row: HEALTH's checks name notes.md, so a bare search would not do.
    const order = [
      "waiting on you",
      "health",
      "changes",
      "earlier",
      "risk",
      "agents",
      "assumptions",
      "observer",
      "notes",
    ].map((title) => rows.findIndex((l) => new RegExp(`│ +[▸▾] ${title} `).test(l)));
    expect(order.every((i) => i > -1)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  test("changes and earlier, opened, show their empty states", async () => {
    const { openSections } = await mountApp({ height: 70, layout: OPEN });
    const screen = await openSections("earlier", "changes");
    const rows = screen.split("\n");
    const changes = rows.findIndex((l) => l.includes("files Claude edits land here"));
    const earlier = rows.findIndex((l) => l.includes("your prompts stack up here"));
    expect(changes).toBeGreaterThan(-1);
    expect(earlier).toBeGreaterThan(changes);
    // The caption sits alone under its title band: no placeholder rows above it.
    // The panel's column only: the start screen sits in the thread, left of it.
    const panelOf = (row: string | undefined) => (row ?? "").slice((row ?? "").indexOf("│") + 1);
    for (const at of [changes, earlier]) expect(panelOf(rows[at - 1]).trim()).toBe("");
    expect(screen).not.toContain("No changes yet.");
    expect(screen).not.toContain("No prompts yet.");
  });

  test("changes lists a file with its summed counts in the key; earlier lists the prompts", async () => {
    const { frame } = await mountApp({
      height: 70,
      layout: OPEN,
      events: [
        prompt("fix it\nplease"),
        edit("t1", "a\nb\n", "a\nx\ny\nz\n"),
        edit("t2", "k\n", "k\nm\nn\n"),
      ],
    });
    const screen = await frame();
    expect(screen).toMatch(/changes ╱+ \+5 −1/);
    expect(screen).toContain("a.ts");
    expect(screen).toContain("01 fix it");
    expect(screen).toMatch(/earlier ╱+ 1 turn/);
  });

  test("changes shows 6 files then +2 more", async () => {
    const edits = Array.from(
      { length: 8 },
      (_, i): RigEventBody => ({
        type: "tool_call",
        sessionId: SID,
        toolCallId: `t${i}`,
        title: `Edit f${i}.ts`,
        status: "completed",
        content: [{ type: "diff", path: `src/f${i}.ts`, oldText: null, newText: "x\n" }],
      }),
    );
    const screen = await (await mountApp({ height: 80, layout: OPEN, events: edits })).frame();
    expect(screen.split("\n").filter((l) => /│ +f\d\.ts +▰/.test(l))).toHaveLength(6);
    expect(screen).toContain("+2 more");
  });

  test("earlier keeps the newest 6 prompts under +2 earlier", async () => {
    const prompts = Array.from({ length: 8 }, (_, i) => prompt(`ask ${i + 1}`));
    const screen = await (await mountApp({ height: 80, layout: OPEN, events: prompts })).frame();
    const at = screen.indexOf("+2 earlier");
    expect(at).toBeGreaterThan(-1);
    for (const n of ["03 ask 3", "04 ask 4", "05 ask 5", "06 ask 6", "07 ask 7", "08 ask 8"]) {
      expect(screen.indexOf(n)).toBeGreaterThan(at);
    }
    expect(screen).not.toContain("02 ask 2");
    expect(screen).toMatch(/earlier ╱+ 8 turns/);
  });

  test("a section title is its lowercase name then a stripe rule, with no number chip", async () => {
    const { frame } = await mountApp({
      height: 50,
      layout: OPEN,
      events: [edit("t1", "a\n", "b\n")],
    });
    const screen = await frame();
    expect(screen).toMatch(/ changes ╱+/);
    expect(screen).not.toMatch(/ 1 {2}changes/);
    expect(screen).not.toContain("1 changes");
  });

  test("a critical risk draws the risk name in danger", async () => {
    const { setup, frame, theme } = await mountApp({
      height: 50,
      layout: OPEN,
      events: [prompt("go"), bash("t1", "Delete build output", "rm -rf dist")],
    });
    await frame();
    const name = setup
      .captureSpans()
      .lines.flatMap((l) => l.spans)
      .find((x) => x.text === "risk");
    expect(hex(name?.fg)).toBe(theme.danger);
  });

  test("section names take their owner's colour", async () => {
    expect(Object.fromEntries(SECTION_ORDER.map((id) => [id, SECTIONS[id].owner]))).toEqual({
      waiting: "you",
      changes: "claude",
      earlier: "you",
      risk: "rig",
      agents: "claude",
      assumptions: "claude",
      observer: "rig",
      notes: "you",
      health: "rig",
    });
    const { setup, frame, theme } = await mountApp({ height: 70, layout: OPEN });
    await frame();
    const spans = setup
      .captureSpans()
      .lines.slice(HUD_ROWS)
      .flatMap((l) => l.spans);
    const fg = (name: string) => hex(spans.find((x) => x.text === name)?.fg);
    for (const name of ["changes", "agents", "assumptions"]) expect(fg(name)).toBe(theme.claude);
    for (const name of ["earlier", "notes"]) expect(fg(name)).toBe(theme.you);
    for (const name of ["risk", "observer", "health"]) expect(fg(name)).toBe(theme.fg);
  });

  test("a warn title row gets the warn band, a danger one the danger band", async () => {
    const warn = await mountApp({ height: 70, layout: OPEN });
    warn.log.append(permission());
    await warn.frame();
    const bgOf = (m: { setup: { captureSpans(): CapturedFrame } }, name: string) =>
      hex(
        m.setup
          .captureSpans()
          .lines.slice(HUD_ROWS)
          .flatMap((l) => l.spans)
          .find((x) => x.text === name)?.bg,
      );
    expect(bgOf(warn, "waiting on you")).toBe(warn.theme.warnBand);

    const danger = await mountApp({
      height: 70,
      layout: OPEN,
      events: [prompt("go"), bash("t1", "Delete build output", "rm -rf dist")],
    });
    await danger.frame();
    expect(bgOf(danger, "risk")).toBe(danger.theme.dangerBand);
  });

  test("the cursor's selection wins over the alarm band", async () => {
    const m = await mountApp({
      height: 70,
      layout: OPEN,
      events: [prompt("go"), bash("t1", "Delete build output", "rm -rf dist")],
    });
    await m.frame();
    m.setup.mockInput.pressKey("p", { ctrl: true });
    // From health: changes, earlier, then risk.
    for (let i = 0; i < 3; i++) m.setup.mockInput.pressArrow("down");
    await m.frame();
    const risk = m.setup
      .captureSpans()
      .lines.slice(HUD_ROWS)
      .flatMap((l) => l.spans)
      .find((x) => x.text === "risk");
    expect(hex(risk?.bg)).toBe(m.theme.sel);
  });

  test("first launch collapses EARLIER, ASSUMPTIONS and NOTES", async () => {
    const { frame } = await mountApp({
      height: 60,
      // Each of the three has content, so its pill can only come from the default layout.
      events: [
        prompt("fix it"),
        edit("t1", "a\n", "b\n"),
        {
          type: "observer_result",
          sessionId: SID,
          model: "qwen3:4b",
          overview: "Fixing the login redirect.",
          assumptions: [{ text: "Redis holds sessions", cites: [] }],
          summaries: {},
        },
      ],
      notes: { text: "- shipped APP-105" },
    });
    expect(DEFAULT_LAYOUT.collapsed).toEqual(["earlier", "assumptions", "notes"]);
    const screen = await frame();
    expect(screen).toMatch(/▸ earlier 1 turn /);
    expect(screen).toMatch(/▸ assumptions 1 open /);
    expect(screen).toMatch(/▸ notes /);
    expect(screen).toMatch(/│ +a\.ts +▰/);
    expect(screen).not.toContain("01 fix it");
    expect(screen).not.toContain("Redis holds sessions");
    expect(screen).not.toContain("shipped APP-105");
  });

  test("clicking a title band toggles it and saves the collapsed set", async () => {
    const { setup, frame, savedLayouts } = await mountApp({
      height: 50,
      events: [edit("t1", "a\n", "b\n")],
    });
    const open = at(await frame(), "changes");
    await setup.mockMouse.click(open.x, open.y);
    // The file's row in CHANGES (the transcript's tool row also names a.ts).
    const fileRow = /│ +a\.ts +▰/;
    expect(await frame()).not.toMatch(fileRow);
    expect(savedLayouts.at(-1)?.collapsed).toContain("changes");
    const pill = at(await frame(), "changes");
    await setup.mockMouse.click(pill.x, pill.y);
    expect(await frame()).toMatch(fileRow);
    expect(savedLayouts.at(-1)?.collapsed).not.toContain("changes");
  });

  test("WAITING ON YOU never collapses: click and enter do nothing, nothing is saved", async () => {
    const { setup, frame, log, savedLayouts } = await mountApp({ height: 50, layout: OPEN });
    log.append(permission());
    // A click on text selects it and copies on release; the test terminal has no clipboard.
    setup.renderer.copyToClipboardOSC52 = () => true;
    const { x, y } = at(await frame(), "waiting on you");
    await setup.mockMouse.click(x, y);
    expect(await frame()).toContain("waiting on you");
    setup.mockInput.pressKey("p", { ctrl: true });
    setup.mockInput.pressEnter();
    expect(await frame()).toContain("waiting on you");
    expect(savedLayouts.flatMap((l) => l.collapsed)).not.toContain("waiting");
  });

  test("a saved layout that collapsed waiting opens it anyway", async () => {
    const { frame, log } = await mountApp({
      height: 50,
      layout: { panelWidth: 58, tickerWidth: 26, collapsed: ["waiting"] },
    });
    log.append(permission());
    expect(await frame()).toContain("waiting on you");
  });

  test("enter on a focused title toggles it", async () => {
    const { setup, frame, savedLayouts } = await mountApp({ height: 50 });
    setup.mockInput.pressKey("p", { ctrl: true });
    // The cursor starts on HEALTH, the first shown title, folded while all clear.
    expect(await frame()).not.toContain("config.toml clean");
    setup.mockInput.pressEnter();
    expect(await frame()).toContain("config.toml clean");
    setup.mockInput.pressEnter();
    expect(await frame()).not.toContain("config.toml clean");
    expect(savedLayouts.flatMap((l) => l.collapsed)).not.toContain("health");
  });

  test("a saved layout's retired todo id is dropped, not kept or shown as a pill", async () => {
    const { setup, frame, savedLayouts } = await mountApp({
      height: 50,
      layout: { panelWidth: 58, tickerWidth: 26, collapsed: ["todo", "risk"] },
      events: [edit("t1", "a\n", "b\n")],
    });
    const { x, y } = at(await frame(), "changes");
    await setup.mockMouse.click(x, y);
    expect(savedLayouts.at(-1)?.collapsed).toEqual(["risk", "changes"]);
  });

  test("ctrl+p walks the observer title between assumptions and notes", async () => {
    const { setup, theme, frame } = await mountApp({ height: 70, layout: OPEN });
    await frame();
    setup.mockInput.pressKey("p", { ctrl: true });
    const bg = async (name: string) => {
      await frame();
      const spans = setup
        .captureSpans()
        .lines.slice(HUD_ROWS)
        .flatMap((l) => l.spans);
      return hex(spans.find((s) => s.text === name)?.bg);
    };
    // From health: changes, earlier, risk, agents, assumptions, then observer.
    for (let i = 0; i < 5; i++) setup.mockInput.pressArrow("down");
    expect(await bg("assumptions")).toBe(theme.sel);
    setup.mockInput.pressArrow("down");
    expect(await bg("observer")).toBe(theme.sel);
    setup.mockInput.pressArrow("down");
    expect(await bg("notes")).toBe(theme.sel);
  });

  test("a collapsed section keeps its summary", async () => {
    const { setup, frame, frameWhere } = await mountApp({
      // NOTES is the last section.
      height: 60,
      now: () => 10 * HOUR,
      notes: { text: "- shipped APP-105", editedAt: 8 * HOUR },
    });
    const screen = await frame();
    expect(screen).toMatch(/ notes 2h ago ╱+/);
    expect(screen).not.toContain("shipped APP-105");
    expect(screen).toContain("2h ago");
    // The pill, not HEALTH's notes.md check.
    const { x, y } = at(screen, "notes 2h ago");
    await setup.mockMouse.click(x, y);
    // The notes' markdown is parsed off the render clock.
    expect(await frameWhere((f) => f.includes("shipped APP-105"))).toContain("shipped APP-105");
  });

  test("a collapsed section's rows leave the cursor walk", async () => {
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
    const open = await mountApp({ height: 50, events: [flagged] });
    open.setup.mockInput.pressKey("p", { ctrl: true });
    expect(await open.walkPanelTo("✕ Deletes files")).toContain("› ✕ Deletes files");

    const shut = await mountApp({
      height: 50,
      events: [flagged],
      layout: { panelWidth: 58, tickerWidth: 26, collapsed: ["risk"] },
    });
    shut.setup.mockInput.pressKey("p", { ctrl: true });
    expect(await shut.walkPanelTo("✕ Deletes files")).not.toContain("› ✕ Deletes files");
  });
});

describe("panel bands and pills", () => {
  test("an open section's title is its lowercase name, a rule and no marker", async () => {
    const { frame } = await mountApp({
      height: 50,
      layout: OPEN,
      events: [edit("t1", "a\n", "b\n")],
    });
    const screen = await frame();
    expect(screen.split("\n").some((l) => /│ +▾ changes ╱+/.test(l))).toBe(true);
    expect(screen).not.toMatch(/▸ changes/);
  });

  test("each collapsed section is one title row with its own rule", async () => {
    const { frame } = await mountApp({ height: 60 });
    const rows = (await frame())
      .split("\n")
      .filter((l) => /│ +▸ (earlier|assumptions|notes) [^╱]*╱╱/.test(l));
    expect(rows.length).toBe(3);
    // Only the panel's column: the start screen's text sits left of it.
    expect(
      rows.map((l) => /(earlier|assumptions|notes)/.exec(l.slice(l.indexOf("│")))?.[1]),
    ).toEqual(["earlier", "assumptions", "notes"]);
  });

  test("a collapsed section's row starts with a ▸, an open one has none", async () => {
    const { frame } = await mountApp({ height: 60, events: [edit("t1", "a\n", "b\n")] });
    const rows = (await frame()).split("\n").slice(HUD_ROWS);
    expect(rows.some((l) => /│ +▸ notes /.test(l))).toBe(true);
    expect(rows.some((l) => /│ +▾ changes ╱/.test(l))).toBe(true);
    expect(rows.some((l) => /▸ changes/.test(l))).toBe(false);
  });

  test("enter on the notes pill opens NOTES", async () => {
    const { setup, frame, savedLayouts } = await mountApp({ height: 70 });
    setup.mockInput.pressKey("p", { ctrl: true });
    // The cursor starts on health; changes, earlier, risk, agents, assumptions and observer come before notes.
    for (let i = 0; i < 7; i++) setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    expect(savedLayouts.at(-1)?.collapsed).not.toContain("notes");
    expect(await frame()).toContain("no notes yet · /notes to add");
  });

  test("opening a section with motion on unfolds it one body row a frame", async () => {
    // One word a row: each is wider than half the body, so it wraps onto its own line.
    const words = ["alpha", "bravo", "charlie"].map((w) => w.repeat(6));
    const { setup, frame, clock } = await mountApp({
      width: 200,
      height: 70,
      motion: true,
      layout: { panelWidth: 58, tickerWidth: 26, collapsed: ["observer"] },
      events: [
        {
          type: "observer_result",
          sessionId: SID,
          model: "qwen3:4b",
          overview: words.join(" "),
          assumptions: [],
          summaries: {},
        },
      ],
    });
    const pill = at(await frame(), "observer");
    await setup.mockMouse.click(pill.x, pill.y);
    const rows = (f: string) => words.filter((w) => f.includes(w)).length;
    expect(rows(await frame())).toBe(1);
    clock.advance(90);
    expect(rows(await frame())).toBe(2);
    for (let i = 0; i < 9; i++) {
      clock.advance(90);
      await frame();
    }
    expect(rows(await frame())).toBe(3);
  });
});

/** Every section empty or clear: the data `autoFoldedSections` reads, nothing else. */
const quiet = (over: Partial<PanelProps> = {}): PanelProps => ({
  subagents: { mainSessionId: "m", byId: {}, order: [] },
  context: { sessionId: "m" },
  waiting: [],
  windowFocused: false,
  project: "acme-api",
  risk: [],
  health: { metrics: undefined, signals: [], boot: [] },
  observer: initialObserver("m"),
  observerBand: () => "",
  assumptions: [],
  changes: [],
  turns: [],
  notes: { text: "" },
  collapsed: [],
  tick: 0,
  now: 0,
  syntax: undefined as unknown as SyntaxStyle,
  ...over,
});

const ALL_QUIET: SectionId[] = [
  "health",
  "changes",
  "earlier",
  "risk",
  "agents",
  "assumptions",
  "observer",
  "notes",
];

describe("auto-folded sections", () => {
  test("every empty or all-clear section folds; waiting never does", () => {
    expect(autoFoldedSections(quiet())).toEqual(ALL_QUIET);
    const waiting = quiet({
      waiting: [{ tab: "1 claude", here: true, request: { kind: "question" } as never }],
    });
    expect(autoFoldedSections(waiting)).not.toContain("waiting");
  });

  test("a section with something in it stays open", () => {
    const open = (over: Partial<PanelProps>) => {
      const before = new Set(ALL_QUIET);
      for (const id of autoFoldedSections(quiet(over))) before.delete(id);
      return [...before];
    };
    expect(
      open({ changes: [{ path: "a.ts", added: 1, removed: 0 }] as PanelProps["changes"] }),
    ).toEqual(["changes"]);
    expect(open({ turns: [{ key: "k", n: 1, text: "go", current: false }] })).toEqual(["earlier"]);
    const a = {
      sessionId: "a",
      status: "running" as const,
      startedAt: 0,
      transcript: initialTranscript("a"),
    };
    expect(open({ subagents: { mainSessionId: "m", byId: { a }, order: ["a"] } })).toEqual([
      "agents",
    ]);
    expect(
      open({
        assumptions: [{ id: "x", source: "agent", text: "t", cites: [], sessionId: "m", at: 0 }],
      }),
    ).toEqual(["assumptions"]);
    expect(open({ notes: { text: "- ship it" } })).toEqual(["notes"]);
    expect(open({ observer: { ...initialObserver("m"), overview: "doing things" } })).toEqual([
      "observer",
    ]);
    const flag = {
      id: "t1:destructive",
      rule: "destructive",
      label: "Deletes files",
      subject: "rm -rf dist",
      sessionId: "m",
      toolCallId: "t1",
      seq: 1,
    };
    expect(open({ risk: [flag] as PanelProps["risk"] })).toEqual(["risk"]);
    const health = (h: Partial<PanelProps["health"]>) =>
      open({ health: { metrics: undefined, signals: [], boot: [], ...h } });
    expect(health({ signals: [{ kind: "same_file", label: "same file 4x" }] })).toEqual(["health"]);
    expect(health({ boot: [{ id: "git", status: "warn", detail: "no repo" }] })).toEqual([
      "health",
    ]);
    expect(health({ boot: [{ id: "claude", status: "fail", detail: "missing" }] })).toEqual([
      "health",
    ]);
    // Boot trouble only counts before the first turn's metrics.
    const metrics = { running: false, turnMs: 1000 } as HealthMetrics;
    expect(health({ metrics, boot: [{ id: "git", status: "warn", detail: "no repo" }] })).toEqual(
      [],
    );
    expect(health({ boot: [{ id: "git", status: "ok", detail: "main" }] })).toEqual([]);
  });

  test("folded = hand-collapsed plus auto-folded ones not opened", () => {
    expect(foldedSections(["notes"], ["risk", "agents"], ["agents"])).toEqual(["notes", "risk"]);
    expect(foldedSections([], ["risk"], [])).toEqual(["risk"]);
    expect(foldedSections(["risk"], ["risk"], [])).toEqual(["risk"]);
  });

  test("nav entries follow the folded set", () => {
    const target = {
      id: "risk:destructive",
      sessionId: "m",
      anchor: "t1",
      section: "risk" as const,
    };
    const folded = foldedSections([], ["risk"], []);
    expect(panelNav(["risk"], folded, [target]).map((n) => n.id)).toEqual(["title:risk"]);
    const opened = foldedSections([], ["risk"], ["risk"]);
    expect(panelNav(["risk"], opened, [target]).map((n) => n.id)).toEqual([
      "title:risk",
      target.id,
    ]);
  });

  test("an empty section is a pill reading none yet; risk with no flags reads clean in ok", async () => {
    const { setup, frame, theme } = await mountApp({ height: 70, layout: OPEN });
    const screen = await frame();
    expect(screen).toMatch(/▸ changes none yet ╱/);
    expect(screen).toMatch(/▸ risk clean ╱/);
    expect(screen).not.toContain("files Claude edits land here");
    const spans = setup
      .captureSpans()
      .lines.slice(HUD_ROWS)
      .flatMap((l) => l.spans);
    expect(hex(spans.find((s) => s.text === "clean")?.fg)).toBe(theme.ok);
    expect(hex(spans.find((s) => s.text === "none yet")?.fg)).toBe(theme.subtle);
  });

  test("a toggle opens an auto-folded section, a second folds it, and neither is saved", async () => {
    const { setup, frame, log, savedLayouts } = await mountApp({ height: 70, layout: OPEN });
    const pill = at(await frame(), "changes none yet");
    await setup.mockMouse.click(pill.x, pill.y);
    expect(await frame()).toContain("files Claude edits land here");
    // Still open after something else re-renders the panel.
    log.append(prompt("go"));
    expect(await frame()).toContain("files Claude edits land here");
    expect(savedLayouts.flatMap((l) => l.collapsed)).not.toContain("changes");
    for (const l of savedLayouts) expect(Object.keys(l)).not.toContain("opened");
    const band = at(await frame(), "changes");
    await setup.mockMouse.click(band.x, band.y);
    expect(await frame()).toMatch(/▸ changes none yet ╱/);
    expect(savedLayouts.flatMap((l) => l.collapsed)).not.toContain("changes");
  });

  test("opening a hand-collapsed, auto-folded section drops it from the saved set", async () => {
    const { setup, frame, savedLayouts } = await mountApp({
      height: 70,
      layout: { panelWidth: 58, tickerWidth: 26, collapsed: ["changes"] },
    });
    const pill = at(await frame(), "changes none yet");
    await setup.mockMouse.click(pill.x, pill.y);
    expect(await frame()).toContain("files Claude edits land here");
    expect(savedLayouts.at(-1)?.collapsed).not.toContain("changes");
    const band = at(await frame(), "changes");
    await setup.mockMouse.click(band.x, band.y);
    expect(await frame()).toMatch(/▸ changes none yet ╱/);
  });

  test("a section with a warning shows its body", async () => {
    const { frame } = await mountApp({
      height: 70,
      layout: OPEN,
      events: [prompt("go"), bash("t1", "Delete build output", "rm -rf dist")],
    });
    const screen = await frame();
    expect(screen).not.toMatch(/▸ risk/);
    expect(screen).toContain("Deletes files");
  });

  test("the cursor walks the drawn sections: a folded section's rows are skipped", async () => {
    const m = await mountApp({ height: 70, layout: OPEN });
    m.setup.mockInput.pressKey("p", { ctrl: true });
    // Every section is a pill here, so each arrow lands on the next title.
    for (let i = 0; i < 3; i++) m.setup.mockInput.pressArrow("down");
    await m.frame();
    const risk = m.setup
      .captureSpans()
      .lines.slice(HUD_ROWS)
      .flatMap((l) => l.spans)
      .find((x) => x.text === "risk");
    expect(hex(risk?.bg)).toBe(m.theme.sel);
  });
});

describe("section tones", () => {
  const tone = (id: SectionId, over: Partial<PanelProps> = {}) => SECTIONS[id].tone?.(quiet(over));
  const flag = (rule: RiskFlag["rule"]): RiskFlag => ({
    id: rule,
    label: rule,
    seq: 1,
    rule,
    subject: "x",
    sessionId: "m",
    toolCallId: "t1",
    at: 0,
  });
  const agent = {
    sessionId: "a",
    status: "running" as const,
    startedAt: 0,
    transcript: initialTranscript("a"),
  };
  const request = (kind: "permission" | "question") => ({
    waiting: [{ tab: "1 claude", here: true, request: { kind } as never }],
  });

  test("tones follow the section's state", () => {
    expect(tone("risk")).toBe("ok");
    expect(tone("risk", { risk: [flag("outside_cwd")] })).toBe("warn");
    expect(tone("risk", { risk: [flag("outside_cwd"), flag("destructive")] })).toBe("danger");
    expect(
      tone("agents", { subagents: { mainSessionId: "m", byId: { a: agent }, order: ["a"] } }),
    ).toBe("accent");
    expect(tone("agents")).toBe("muted");
    expect(tone("waiting", request("permission"))).toBe("warn");
    expect(tone("waiting", request("question"))).toBe("accent");
    expect(tone("notes")).toBeUndefined();
    expect(tone("health")).toBe("muted");
    expect(
      tone("health", {
        health: { metrics: undefined, signals: [{ label: "stuck" } as never], boot: [] },
      }),
    ).toBe("warn");
  });
});
