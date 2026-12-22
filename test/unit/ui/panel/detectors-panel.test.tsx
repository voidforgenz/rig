import { describe, expect, test } from "bun:test";
import { DEFAULT_THRESHOLDS } from "../../../../src/detectors/health.ts";
import type { RigEventBody } from "../../../../src/state/events.ts";
import { HUD_ROWS, mountApp, SID } from "../../../support/ui.tsx";

/** Every section expanded, so bodies are on screen. */
const OPEN = { panelWidth: 58, tickerWidth: 26, collapsed: [] };

function hex(rgba: { buffer: ArrayLike<number> } | undefined): string | undefined {
  const b = rgba?.buffer;
  if (!b) return undefined;
  return `#${[b[0], b[1], b[2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`;
}

const bash = (
  toolCallId: string,
  title: string,
  command: string,
  sessionId = SID,
): RigEventBody => ({
  type: "tool_call",
  sessionId,
  toolCallId,
  toolName: "Bash",
  kind: "execute",
  title,
  status: "completed",
  rawInput: { command },
});

const edit = (toolCallId: string, path: string): RigEventBody => ({
  type: "tool_call",
  sessionId: SID,
  toolCallId,
  toolName: "Edit",
  kind: "edit",
  title: `Edit ${path}`,
  status: "completed",
  rawInput: { file_path: path, old_string: "a", new_string: "b" },
});

const prompt = (text: string): RigEventBody => ({ type: "user_prompt", sessionId: SID, text });

/** The panel column of each row (the panel is the right-most 48 columns at 120 wide). */
const panelOf = (frame: string) => frame.split("\n").map((l) => l.slice(-47));

describe("configured thresholds", () => {
  test("health signals use the thresholds from config.toml", async () => {
    const { frame } = await mountApp({
      layout: OPEN,
      height: 50,
      events: [prompt("go"), bash("t1", "List", "ls"), bash("t2", "List", "ls -a")],
      thresholds: { ...DEFAULT_THRESHOLDS, toolCalls: 2 },
    });
    expect(await frame()).toContain("2 tool calls, no message");
  });
});

/** The risk section's body rows: from the row after the band's blank line to the next blank. */
const riskBody = (panel: string[]) => {
  const at = panel.findIndex((l) => /risk[ ╱]/.test(l));
  const body: string[] = [];
  for (let i = at + 2; i < panel.length && (panel[i] ?? "").replace("│", "").trim() !== ""; i++) {
    body.push(panel[i] ?? "");
  }
  return body;
};

describe("RISK section (rulebook)", () => {
  test("every rule has a row in a fixed order; a hit shows count, age and its subject", async () => {
    const { frame } = await mountApp({
      layout: OPEN,
      height: 60,
      events: [
        prompt("clean up"),
        bash("t1", "Delete build output", "cd x && mkdir -p y && rm -rf dist"),
        edit("e1", "src/auth/a.ts"),
      ],
    });
    const body = riskBody(panelOf(await frame()));
    expect(body).toHaveLength(6);
    expect(body[0]).toMatch(/✕ Deletes files\s+1\s+\d+s ago/);
    expect(body[1]?.trim()).toBe("rm -rf dist");
    expect(body[2]).toMatch(/▲ Sensitive area\s+1\s+\d+s ago/);
    expect(body[3]?.trim()).toBe("auth  src/auth/a.ts");
    expect(body[4]?.trim()).toBe("✓ Writes outside acme-api/");
    expect(body[5]?.trim()).toBe("✓ Changes dependencies");
  });

  test("the key counts deletes and warned tool calls; colours follow the rule", async () => {
    const { setup, frame, theme } = await mountApp({
      layout: OPEN,
      height: 60,
      events: [
        prompt("go"),
        bash("t1", "Delete", "rm -rf dist"),
        edit("e1", "/elsewhere/src/auth/a.ts"),
        edit("e2", "package.json"),
      ],
    });
    const panel = panelOf(await frame()).join("\n");
    // e1 is sensitive and outside: one tool call, one warning.
    expect(panel).toMatch(/risk[ ╱]+1 delete {2}2 warnings/);
    const spans = setup.captureSpans().lines.flatMap((l) => l.spans);
    const glyph = (mark: string, name: string) =>
      hex(spans.find((s, i) => s.text.startsWith(mark) && spans[i + 1]?.text.startsWith(name))?.fg);
    expect(glyph("✕", "Deletes files")).toBe(theme.danger);
    expect(glyph("▲", "Sensitive area")).toBe(theme.warn);
    expect(glyph("▲", "Changes dependencies")).toBe(theme.info);
    expect(hex(spans.find((s) => s.text === "risk")?.fg)).toBe(theme.danger);
  });

  test("no hits: folded, reading clean; opened, all four rules dim with a check, no caption", async () => {
    const { setup, frame, theme, openSections } = await mountApp({
      layout: OPEN,
      height: 70,
      events: [prompt("look"), bash("t1", "grep", `grep "rm -rf" notes.md`)],
    });
    expect(
      panelOf(await frame())
        .find((l) => /risk /.test(l))
        ?.trim(),
    ).toMatch(/^▸ risk clean ╱+$/);
    const panel = panelOf(await openSections("risk"));
    expect(panel.find((l) => /risk[ ╱]/.test(l))?.trim()).toMatch(/^▾ risk[ ╱]+clean$/);
    expect(riskBody(panel).map((l) => l.trim())).toEqual([
      "✓ Deletes files",
      "✓ Sensitive area",
      "✓ Writes outside acme-api/",
      "✓ Changes dependencies",
    ]);
    expect(panel.join("\n")).not.toContain("risky commands get flagged here");
    const name = setup
      .captureSpans()
      .lines.flatMap((l) => l.spans)
      .find((s) => s.text.includes("Deletes files"));
    expect(hex(name?.fg)).toBe(theme.subtle);
  });

  test("many hits of one rule: one row with the count and only the newest subject", async () => {
    const events = [
      prompt("go"),
      ...Array.from({ length: 7 }, (_, i) => bash(`t${i}`, `t${i}`, `rm -rf d${i}`)),
    ];
    const { frame } = await mountApp({ layout: OPEN, height: 50, events });
    const panel = panelOf(await frame()).join("\n");
    expect(panel).toMatch(/risk[ ╱]+7 deletes/);
    expect(panel).toMatch(/✕ Deletes files\s+7/);
    expect(panel).toContain("rm -rf d6");
    expect(panel).not.toContain("rm -rf d5");
    expect(panel).not.toContain("latest:");
    expect(panel).not.toMatch(/[▓█]{3}/);
  });

  test("a narrow panel drops the age before the name wraps", async () => {
    const { frame } = await mountApp({
      layout: { ...OPEN, panelWidth: 38 },
      height: 60,
      events: [prompt("go"), edit("e1", "package.json")],
    });
    const lines = (await frame()).split("\n");
    const row = lines.find((l) => l.includes("Changes dependencies")) ?? "";
    expect(row).toMatch(/Changes dependencies\s+1/);
    expect(row).not.toContain("ago");
    expect(lines.filter((l) => l.includes("Changes"))).toHaveLength(1);
  });
});

describe("HEALTH section", () => {
  test("lists Rig's six checks before the first prompt, with the count in the key", async () => {
    const { openSections } = await mountApp({ layout: OPEN, height: 50 });
    // All clear, so it folds on its own.
    const panel = panelOf(await openSections("health"));
    const at = panel.findIndex((l) => l.includes("health"));
    // The test app has not read the account's limits yet.
    expect(panel[at]).toMatch(/health[ ╱]+5\/6 ok/);
    const strip = (l: string) => l.replace(/[│█▀▄]/g, "").trim();
    expect(panel.slice(at + 2, at + 8).map(strip)).toEqual([
      "✓ claude    Opus 5.5",
      "◌ account   reading limits",
      "✓ config    config.toml clean",
      "✓ git       not a git repo",
      "✓ runner    model server ready",
      "✓ notes.md  none yet · /notes",
    ]);
    expect(panel.join("\n")).not.toContain("No turns yet");
  });

  test("shows the turn's metrics", async () => {
    const { openSections } = await mountApp({
      layout: OPEN,
      height: 70,
      events: [
        prompt("go"),
        edit("e1", "src/a.ts"),
        edit("e2", "src/a.ts"),
        { ...bash("s1", "lint", "bun run lint"), status: "failed" } as RigEventBody,
      ],
    });
    // No signals, so it folds on its own.
    const panel = panelOf(await openSections("health")).join("\n");
    // events at 1s, the app clock at 13s
    expect(panel).toContain("turn          12s");
    expect(panel).toContain("tool calls    3");
    expect(panel).toContain("max edits     2 · src/a.ts");
    expect(panel).toContain("failing       1 cmd · 0 test");
    expect(panel).toContain("last message  12s ago");
    // The boot checks give way to the metrics once a prompt is in.
    expect(panel).not.toContain("config.toml clean");
    expect(panel).not.toMatch(/\d\/6 ok/);
  });

  test("a thrash signal shows above the metrics", async () => {
    const { frame } = await mountApp({
      layout: OPEN,
      height: 50,
      events: [prompt("go"), ...["e1", "e2", "e3", "e4"].map((id) => edit(id, "src/a.ts"))],
    });
    const panel = panelOf(await frame()).join("\n");
    expect(panel).toContain("edited 4× src/a.ts");
  });
});

describe("panel focus", () => {
  const filler = Array.from({ length: 60 }, (_, i) => prompt(`filler ${i}`));

  test("ctrl+p focuses the panel; enter on a flag scrolls the transcript to its row", async () => {
    const { setup, frame, walkPanelTo } = await mountApp({
      layout: OPEN,
      height: 50,
      events: [prompt("start"), bash("t1", "Delete build output", "rm -rf dist"), ...filler],
    });
    expect(await frame()).not.toContain("Delete build output");
    setup.mockInput.pressKey("p", { ctrl: true });
    expect(await walkPanelTo("✕ Deletes files")).toContain("› ✕ Deletes files");
    setup.mockInput.pressEnter();
    await frame();
    expect(await frame()).toContain("Delete build output");
  });

  test("up and down move between flags and anchored health signals", async () => {
    const { setup, walkPanelTo } = await mountApp({
      layout: OPEN,
      height: 50,
      events: [
        prompt("go"),
        bash("t1", "Delete", "rm -rf dist"),
        ...["e1", "e2", "e3", "e4"].map((id) => edit(id, "src/a.ts")),
      ],
    });
    setup.mockInput.pressKey("p", { ctrl: true });
    expect(await walkPanelTo("✕ Deletes files")).toContain("› ✕ Deletes files");
    expect(await walkPanelTo("▲ edited 4×")).toContain("› ▲ edited 4× src/a.ts");
    expect(await walkPanelTo("✕ Deletes files", "up")).toContain("› ✕ Deletes files");
  });

  test("esc returns to the input; keys typed in the panel never reach it", async () => {
    const { setup, frame, pressEsc, calls, walkPanelTo } = await mountApp({
      layout: OPEN,
      height: 50,
      events: [prompt("go"), bash("t1", "Delete", "rm -rf dist")],
    });
    setup.mockInput.pressKey("p", { ctrl: true });
    await walkPanelTo("✕ Deletes files");
    await setup.mockInput.typeText("zz");
    pressEsc();
    expect(await frame()).not.toContain("› ✕ Deletes files");
    await setup.mockInput.typeText("hi");
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual(["hi"]);
  });

  test("enter on a subagent's flag opens its peek", async () => {
    const { setup, frame, walkPanelTo } = await mountApp({
      layout: OPEN,
      height: 50,
      events: [
        prompt("go"),
        {
          type: "subagent",
          sessionId: SID,
          childSessionId: "child-1",
          agentType: "Explore",
          title: "Find callers",
          state: "running",
        },
        bash("c1", "Push it", "git push -f", "child-1"),
      ],
    });
    setup.mockInput.pressKey("p", { ctrl: true });
    await walkPanelTo("✕ Deletes files");
    setup.mockInput.pressEnter();
    expect(await frame()).toContain("peek · Explore");
  });

  test("narrow: ctrl+p opens the overlay with the panel focused; esc closes it", async () => {
    const { setup, frame, pressEsc, walkPanelTo } = await mountApp({
      layout: OPEN,
      width: 100,
      height: 50,
      events: [prompt("go"), bash("t1", "Delete", "rm -rf dist")],
    });
    setup.mockInput.pressKey("p", { ctrl: true });
    expect(await walkPanelTo("✕ Deletes files")).toContain("› ✕ Deletes files");
    pressEsc();
    expect(await frame()).not.toContain("risk");
  });
});

describe("collapsed pills keep alarms", () => {
  const SHUT = { panelWidth: 58, tickerWidth: 26, collapsed: ["changes", "risk", "health"] };
  const nameFg = (
    setup: { captureSpans(): { lines: { spans: { text: string; fg: never }[] }[] } },
    name: string,
  ) =>
    hex(
      setup
        .captureSpans()
        .lines.slice(HUD_ROWS)
        .flatMap((l) => l.spans)
        .find((s) => s.text === name)?.fg,
    );

  test("a collapsed RISK with a delete shows a danger name and key", async () => {
    const { setup, frame, theme } = await mountApp({
      layout: SHUT,
      height: 50,
      events: [prompt("go"), bash("t1", "Delete build output", "rm -rf dist")],
    });
    expect(await frame()).toMatch(/ risk 1 delete ╱+/);
    expect(nameFg(setup as never, "risk")).toBe(theme.danger);
    const key = setup
      .captureSpans()
      .lines.flatMap((l) => l.spans)
      .find((x) => x.text === "1 delete");
    expect(hex(key?.fg)).toBe(theme.danger);
  });

  test("a collapsed HEALTH with a signal is warn; a quiet CHANGES takes its owner colour", async () => {
    const { setup, frame, theme } = await mountApp({
      layout: SHUT,
      height: 50,
      events: [prompt("go"), ...["e1", "e2", "e3", "e4"].map((id) => edit(id, "src/a.ts"))],
    });
    await frame();
    expect(nameFg(setup as never, "health")).toBe(theme.warn);
    expect(nameFg(setup as never, "changes")).toBe(theme.claude);
  });
});
