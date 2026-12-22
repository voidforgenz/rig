import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RGBA } from "@opentui/core";
import { KeyCodes } from "@opentui/core/testing";
import { readScores, writeSessionScore } from "../../../src/persist/score.ts";
import { bigDigits } from "../../../src/text/format.ts";
import { GUTTER } from "../../../src/ui/theme/spacing.ts";
import { MODEL_AND_MODE, mountApp, permission, SID } from "../../support/ui.tsx";

/** Every section expanded, so bodies are on screen. */
const OPEN = { panelWidth: 58, tickerWidth: 26, collapsed: [] };

describe("layout", () => {
  test("thread is the only bg surface", async () => {
    const { setup, theme } = await mountApp({
      width: 160,
      height: 48,
      layout: OPEN,
      events: [{ type: "user_prompt", sessionId: SID, text: "hello there" }],
    });
    await setup.renderOnce();
    const lines = setup.captureSpans().lines;
    const hex = (c: { buffer: ArrayLike<number> } | undefined) =>
      c
        ? `#${[0, 1, 2]
            .map((i) =>
              Math.round(c.buffer[i] ?? 0)
                .toString(16)
                .padStart(2, "0"),
            )
            .join("")}`
        : "";
    const bgAt = (row: number, col: number) => {
      let x = 0;
      for (const s of lines[row]?.spans ?? []) {
        if (col < x + s.width) return hex(s.bg);
        x += s.width;
      }
      return "";
    };
    const text = setup.captureCharFrame().split("\n");
    const inputRow = text.findIndex((l) => l.includes("Ask Claude, or type / for commands"));
    const inputCol = (text[inputRow] ?? "").indexOf("›");
    expect(bgAt(0, 100)).toBe(theme.sunken);
    // The HUD's blank, label and digit rows all sit on the sunken surface.
    for (const row of [1, 2, 3, 4, 5, 6]) expect(bgAt(row, 100)).toBe(theme.sunken);
    expect(bgAt(20, 3)).toBe(theme.sunken);
    // Column 159 is the panel scrollbar once the panel overflows, so the frame is checked inside it.
    expect(bgAt(20, 158)).toBe(theme.sunken);
    expect(bgAt(inputRow, inputCol - 3)).toBe(theme.sunken);
    expect(bgAt(inputRow, inputCol)).toBe(theme.raised);
    // The panel's edge column (160 wide, panel 58) is part of the sunken frame.
    expect(bgAt(20, 160 - 58)).toBe(theme.sunken);
    expect(bgAt(inputRow - 6, 60)).toBe(theme.bg);
  });

  test("input is as wide as the thread", async () => {
    const { frame } = await mountApp({ width: 160, height: 48, layout: OPEN });
    const rows = (await frame()).split("\n");
    const row = rows.find((l) => l.includes("Ask Claude, or type / for commands")) ?? "";
    const chevron = row.indexOf("›");
    // Ticker (26) + its edge (1) + the surround's 2 + the block's own 2, not the 2 it had when it spanned the ticker.
    expect(chevron).toBe(26 + 1 + 2 + 2);
  });

  test("the input hint never runs into the model label", async () => {
    const { frame } = await mountApp({ width: 120, height: 40, layout: OPEN });
    const line = (await frame()).split("\n").findLast((l) => l.includes("Opus 5.5")) ?? "";
    expect(line).toMatch(/\S {1,}Opus 5\.5 · Manual/);
    expect(line).not.toContain("switchOpus");
  });

  test("the effort sits between the model and the mode; default effort is left out", async () => {
    const effort = (currentValue: string) => ({
      type: "config_options" as const,
      sessionId: SID,
      configOptions: [
        ...MODEL_AND_MODE,
        {
          id: "effort",
          name: "Effort",
          currentValue,
          options: [
            { value: "default", name: "Default" },
            { value: "high", name: "High" },
          ],
        },
      ],
    });
    const lineOf = async (value: string) => {
      const { frame } = await mountApp({
        width: 120,
        height: 40,
        layout: OPEN,
        events: [effort(value)],
      });
      return (await frame()).split("\n").findLast((l) => l.includes("Opus 5.5")) ?? "";
    };
    expect(await lineOf("high")).toMatch(/\S {1,}Opus 5\.5 · high · Manual/);
    expect(await lineOf("default")).toMatch(/Opus 5\.5 · Manual/);
  });

  test("the HUD sits under the header: six rows at 120x40, one line at 120x24", async () => {
    const tall = await mountApp({ width: 120, height: 40, layout: OPEN });
    const rows = (await tall.frame()).split("\n");
    const turnRow = rows.findIndex((l) => l.includes("TURN"));
    expect(turnRow).toBe(2);
    expect(rows[turnRow]).toContain("CONTEXT");
    // The band is six rows: blank, labels, three digit rows, blank.
    expect(rows[turnRow - 1]?.trim()).toBe("");
    expect(rows[turnRow + 3]).toContain(bigDigits("0")[2]);
    expect(rows[turnRow + 4]?.trim()).toBe("");

    const short = await mountApp({ width: 120, height: 24, layout: OPEN });
    const lines = (await short.frame()).split("\n");
    const hud = lines.findIndex((l) => l.includes("TURN 00 · CTX"));
    expect(hud).toBe(1);
    // The input block opens with one padding row above its placeholder line.
    const inputTop = lines.findIndex((l) => l.includes("Ask Claude, or type / for commands")) - 1;
    expect(inputTop - hud - 1).toBeGreaterThanOrEqual(8);
  });

  test("wide: header, tab, transcript column, input block and the panel sections", async () => {
    const { frame } = await mountApp({ width: 120, height: 70, layout: OPEN });
    const f = await frame();
    const firstLine = f.split("\n")[0] ?? "";
    expect(firstLine).toContain("R I G");
    expect(firstLine).toContain("acme-api");
    expect(f).toContain("1 claude");
    expect(f).toContain("Ask Claude, or type / for commands");
    expect(f).toContain("esc cancel · shift+enter newline · tab switch");
    expect(f).toContain("Manual");
    for (const title of [
      "changes",
      "earlier",
      "risk",
      "agents",
      "assumptions",
      "observer",
      "notes",
      "health",
    ]) {
      expect(f).toContain(title);
    }
    expect(f).not.toContain("waiting on you");
    expect(f).not.toMatch(/ context /);
  });

  test("narrow: the panel collapses to a strip; ctrl+p toggles it as an overlay", async () => {
    const { frame, setup } = await mountApp({ width: 100, height: 30 });
    let f = await frame();
    const changesBand = /│ +[▸▾] changes /;
    expect(f).toContain("ctrl+p panel");
    expect(f).not.toContain("changes");

    setup.mockInput.pressKey("p", { ctrl: true });
    f = await frame();
    expect(f).toMatch(changesBand);
    expect(f).toContain("ctrl+p hide");

    setup.mockInput.pressKey("p", { ctrl: true });
    f = await frame();
    expect(f).not.toContain("changes");
  });

  test("below 80×24 only the minimum-size message shows", async () => {
    const { frame } = await mountApp({ width: 70, height: 20 });
    const f = await frame();
    expect(f).toContain("Rig needs at least 80×24");
    expect(f).not.toContain("Ask Claude");
  });

  test("growing past the minimum brings the layout back", async () => {
    const { frame, setup } = await mountApp({ width: 70, height: 20 });
    setup.resize(120, 40);
    expect(await frame()).toContain("Ask Claude");
  });

  test("no line runs past the right edge at 80 columns", async () => {
    const { frame } = await mountApp({
      width: 80,
      height: 24,
      events: [{ type: "user_prompt", sessionId: SID, text: "x".repeat(200) }],
    });
    for (const line of (await frame()).split("\n")) {
      expect(Bun.stringWidth(line)).toBeLessThanOrEqual(80);
    }
  });
});

describe("transcript", () => {
  test("shows the prompt, the agent's markdown and tool rows", async () => {
    const { frame } = await mountApp({
      events: [
        { type: "user_prompt", sessionId: SID, text: "refactor the auth hook" },
        {
          type: "tool_call",
          sessionId: SID,
          toolCallId: "t1",
          title: "Read src/auth/useAuth.ts",
          toolName: "Read",
          kind: "read",
          status: "completed",
        },
        {
          type: "message_chunk",
          sessionId: SID,
          role: "agent",
          messageId: "m1",
          text: "I'll move it onto **SessionStore**.",
        },
      ],
    });
    const f = await frame();
    expect(f).toContain("│  refactor the auth hook");
    expect(f).toContain("✓ Read src/auth/useAuth.ts");
    expect(f).toContain("I'll move it onto SessionStore.");
  });

  test("escape sequences in agent text are stripped before display", async () => {
    const { frameWhere } = await mountApp({
      events: [
        {
          type: "message_chunk",
          sessionId: SID,
          role: "agent",
          text: "safe \u001b]0;PWNED\u0007text",
        },
      ],
    });
    // A finished (non-streaming) markdown block is parsed asynchronously.
    const f = await frameWhere((frame) => frame.includes("safe text"));
    expect(f).not.toContain("PWNED");
  });

  test("failures show their message and recovery key", async () => {
    const { frame } = await mountApp({
      events: [
        {
          type: "failure",
          sessionId: SID,
          kind: "adapter_stopped",
          message: "Adapter stopped.",
          recovery: "restart",
        },
      ],
    });
    const f = await frame();
    expect(f).toContain("Adapter stopped.");
    expect(f).toContain("[r] restart");
  });

  test("r with an empty input recovers from the latest failure; typed r is just text", async () => {
    const { setup, calls } = await mountApp({
      events: [
        {
          type: "failure",
          sessionId: SID,
          kind: "adapter_stopped",
          message: "Adapter stopped.",
          recovery: "restart",
        },
      ],
    });
    await setup.mockInput.typeText("r");
    expect(calls.relaunches).toBe(1);
    await setup.mockInput.typeText("xr");
    expect(calls.relaunches).toBe(1);
  });
});

describe("input", () => {
  test("enter sends the prompt and clears the input", async () => {
    const { setup, calls, frame } = await mountApp();
    await setup.mockInput.typeText("hello");
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual(["hello"]);
    expect(await frame()).toContain("Ask Claude, or type / for commands");
  });

  test("ctrl+j adds a newline instead of sending", async () => {
    const { setup, calls } = await mountApp();
    await setup.mockInput.typeText("a");
    setup.mockInput.pressKey(KeyCodes.LINEFEED);
    await setup.mockInput.typeText("b");
    expect(calls.prompts).toEqual([]);
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual(["a\nb"]);
  });

  test("shift+enter adds a newline where the terminal reports it", async () => {
    const { setup, calls } = await mountApp({ kittyKeyboard: true });
    await setup.mockInput.typeText("a");
    setup.mockInput.pressEnter({ shift: true });
    await setup.mockInput.typeText("b");
    expect(calls.prompts).toEqual([]);
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual(["a\nb"]);
  });

  test("meta+enter (ESC then Enter, what many terminals send for shift+enter) adds a newline", async () => {
    const { setup, calls } = await mountApp();
    await setup.mockInput.typeText("a");
    setup.mockInput.pressEnter({ meta: true });
    await setup.mockInput.typeText("b");
    expect(calls.prompts).toEqual([]);
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual(["a\nb"]);
  });

  test("blank input is not sent", async () => {
    const { setup, calls } = await mountApp();
    await setup.mockInput.typeText("   ");
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual([]);
  });

  test("esc cancels a running turn", async () => {
    const { calls, log, pressEsc } = await mountApp();
    pressEsc();
    expect(calls.cancels).toBe(0);
    log.append({ type: "user_prompt", sessionId: SID, text: "go" });
    pressEsc();
    expect(calls.cancels).toBe(1);
  });

  test("/quit quits instead of prompting", async () => {
    const { setup, calls } = await mountApp();
    await setup.mockInput.typeText("/quit");
    setup.mockInput.pressEnter();
    expect(calls.quits).toBe(1);
    expect(calls.prompts).toEqual([]);
  });

  test("ctrl+c goes to the shutdown path and shows the hint", async () => {
    const { setup, calls, frame } = await mountApp();
    setup.mockInput.pressCtrlC();
    expect(calls.ctrlC).toBe(1);
    expect(await frame()).toContain("ctrl+c again to quit");
  });
});

describe("docked permission window", () => {
  test("empty input: the window takes focus and a key answers it", async () => {
    const { setup, log, calls, frame } = await mountApp();
    log.append(permission());
    let f = await frame();
    expect(f).toContain("permission · Bash");
    expect(f).toContain("1 of 1");
    expect(f).toContain("pnpm prisma migrate dev");
    expect(f).toContain(" a  Allow once ");
    expect(f).toContain(" d  Deny ");
    expect(f).toMatch(/waiting on you[ ╱]+1/);

    await setup.mockInput.typeText("a");
    expect(calls.permissions).toEqual([["tc1", "allow-once"]]);
    log.append({
      type: "permission_outcome",
      sessionId: SID,
      toolCallId: "tc1",
      optionId: "allow-once",
    });
    f = await frame();
    expect(f).not.toContain("permission · Bash");
  });

  test("while typing, focus stays in the input; tab switches, esc goes back", async () => {
    const { setup, log, calls, frame, pressEsc } = await mountApp();
    await setup.mockInput.typeText("draft");
    log.append(permission());
    expect(await frame()).toContain("tab to answer");

    await setup.mockInput.typeText("d");
    expect(calls.permissions).toEqual([]);

    setup.mockInput.pressTab();
    expect(await frame()).toContain("esc back");
    pressEsc();
    expect(calls.cancels).toBe(0);
    await setup.mockInput.typeText("!");
    setup.mockInput.pressTab();
    await setup.mockInput.typeText("d");
    expect(calls.permissions).toEqual([["tc1", "reject"]]);
    setup.mockInput.pressTab();
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual(["draftd!"]);
  });

  test("queued requests show 1 of N", async () => {
    const { log, frame } = await mountApp();
    log.appendAll([permission("tc1"), permission("tc2")]);
    expect(await frame()).toContain("1 of 2");
  });
});

describe("panel and peek", () => {
  const subagent = [
    {
      type: "subagent" as const,
      sessionId: SID,
      childSessionId: "c1",
      title: "find session store usages",
      agentType: "explore",
      state: "running",
    },
    {
      type: "tool_call" as const,
      sessionId: "c1",
      toolCallId: "ct1",
      title: "Grep sessionStore",
      status: "in_progress" as const,
    },
  ];

  test("agents section lists each subagent with elapsed time and latest tool", async () => {
    const { frame } = await mountApp({
      events: subagent,
      now: () => 13_000,
      layout: OPEN,
      // AGENTS sits below HEALTH, CHANGES, EARLIER and RISK.
      height: 70,
    });
    const f = await frame();
    expect(f).toMatch(/agents[ ╱]+1 running/);
    expect(f).toMatch(/explore\s+▰{10}/);
    expect(f).toMatch(/Grep sessionStore\s+12s/);
  });

  test("context section shows a bar and percent", async () => {
    const { frame } = await mountApp({
      events: [{ type: "usage", sessionId: SID, used: 610, size: 1000 }],
    });
    expect(await frame()).toContain(bigDigits("61%")[0]);
  });

  test("ctrl+o opens the peek for the running subagent; esc closes it", async () => {
    const { setup, frame, calls, pressEsc } = await mountApp({ events: subagent });
    setup.mockInput.pressKey("o", { ctrl: true });
    let f = await frame();
    expect(f).toContain("peek · explore");
    expect(f).toContain("⣾ Grep sessionStore  12s");
    pressEsc();
    f = await frame();
    expect(f).not.toContain("peek · explore");
    expect(calls.cancels).toBe(0);
  });

  test("ctrl+o with no subagents does nothing", async () => {
    const { setup, frame } = await mountApp();
    setup.mockInput.pressKey("o", { ctrl: true });
    expect(await frame()).not.toContain("peek ·");
  });
});

describe("sidebar feet", () => {
  const tool = (id: string, status: "completed" | "failed" | "in_progress") =>
    ({
      type: "tool_call",
      sessionId: SID,
      toolCallId: id,
      title: `Read ${id}.ts`,
      status,
    }) as never;
  const prompt = { type: "user_prompt", sessionId: SID, text: "go" } as never;
  const turnEnd = { type: "turn_end", sessionId: SID, stopReason: "end_turn" } as never;
  const tempScore = () => join(mkdtempSync(join(tmpdir(), "rig-score-")), "score.json");

  test("the boxes' label row is the prompt row; the stripe is the last row", async () => {
    const { frame } = await mountApp({
      width: 180,
      height: 40,
      layout: OPEN,
      events: [prompt, tool("a", "completed"), tool("b", "failed"), turnEnd],
    });
    const lines = (await frame()).split("\n");
    const promptRow = lines.findIndex((l) => l.includes("Ask Claude, or type / for commands"));
    expect(lines.findIndex((l) => l.includes("1UP"))).toBe(promptRow);
    expect(lines.findIndex((l) => /TIME\s+LINES/.test(l))).toBe(promptRow);
    expect(lines[promptRow + 1]).toMatch(/000002\s+1 failed/);
    expect(lines[promptRow + 2]).toContain("tool calls");
    // The session started at the log's 1 s; the app's clock reads 13 s.
    expect(lines[promptRow + 1]).toContain("00:12");
    const last = lines[39] ?? "";
    expect(last.slice(GUTTER, OPEN.tickerWidth - GUTTER)).toBe(
      "╱".repeat(OPEN.tickerWidth - 2 * GUTTER),
    );
    expect(last.trimEnd().endsWith("╱")).toBe(true);
  });

  test("a cancelled turn whose tool never finished leaves the stripe idle, not the tool's", async () => {
    const cancelled = { type: "turn_end", sessionId: SID, stopReason: "cancelled" } as never;
    const { setup, theme, frame } = await mountApp({
      width: 180,
      height: 40,
      layout: OPEN,
      events: [prompt, tool("a", "in_progress"), cancelled],
    });
    await frame();
    const stripe = setup.captureSpans().lines[39]?.spans.find((s) => s.text.includes("╱╱╱"));
    const ints = (hex: string) => RGBA.fromHex(hex).toInts();
    expect(stripe?.fg.toInts()).toEqual(ints(theme.border));
  });

  test("with a 4-line prompt the feet are still the last 6 rows", async () => {
    const { setup, frame } = await mountApp({ width: 180, height: 40, layout: OPEN });
    await setup.mockInput.typeText("a");
    for (const ch of "bcd") {
      setup.mockInput.pressKey(KeyCodes.LINEFEED);
      await setup.mockInput.typeText(ch);
    }
    const lines = (await frame()).split("\n");
    expect(lines.findIndex((l) => l.includes("1UP"))).toBe(40 - 5);
    expect(lines.findIndex((l) => l.includes("TIME"))).toBe(40 - 5);
    expect(lines[39]).toContain("╱╱╱");
  });

  test("no ticker foot below the ticker's columns; no panel foot when the panel is narrow", async () => {
    const { frame } = await mountApp({ width: 100, height: 30 });
    const f = await frame();
    expect(f).not.toContain("1UP");
    expect(f).not.toContain("LINES");
  });

  test("a turn's end writes the session's score; other sessions add to the totals", async () => {
    const path = tempScore();
    writeSessionScore(path, "other", { tools: 5, added: 10, removed: 4 });
    const { log, frame } = await mountApp({
      width: 180,
      height: 40,
      layout: OPEN,
      score: { path },
      events: [prompt, tool("a", "completed")],
    });
    let lines = (await frame()).split("\n");
    expect(lines.find((l) => l.includes("000006"))).toBeDefined();
    expect(readScores(path)[SID]).toBeUndefined();
    log.append(turnEnd);
    lines = (await frame()).split("\n");
    expect(readScores(path)[SID]).toMatchObject({ tools: 1, added: 0, removed: 0 });
    // The entry also keeps the session's finished tools for the next session's idle ticker.
    expect(readScores(path)[SID]?.last?.map((r) => r.name)).toEqual(["Read a.ts"]);
    expect(lines.find((l) => l.includes("+10 −4"))).toBeDefined();
  });

  test("a turn that ends in a background tab is written without switching to it", async () => {
    const path = tempScore();
    const { log, addTab, frame } = await mountApp({
      width: 180,
      height: 40,
      layout: OPEN,
      score: { path },
      events: [prompt, tool("a", "completed")],
    });
    addTab("t2", "s2");
    expect(await frame()).toContain("000000");
    log.append(turnEnd);
    expect(readScores(path)[SID]).toMatchObject({ tools: 1, added: 0, removed: 0 });
    // The active tab's totals take the other session's new entry.
    expect(await frame()).toContain("000001");
  });

  test("a resume that replays less keeps the stored score as its floor, and new work adds to it", async () => {
    const path = tempScore();
    writeSessionScore(path, SID, { tools: 5, added: 10, removed: 4 });
    const edit = {
      type: "tool_call",
      sessionId: SID,
      toolCallId: "e",
      title: "Edit x.ts",
      status: "completed",
      content: [
        { type: "diff", path: "x.ts", oldText: "a\nb\nc\nd\n", newText: "1\n2\n3\n4\n5\n6\n" },
      ],
    } as never;
    // The replay rebuilds 3 tools and +6 −4: less than the stored 5 tools and +10.
    const { log, frame } = await mountApp({
      width: 180,
      height: 40,
      layout: OPEN,
      score: { path },
      events: [prompt, tool("a", "completed"), tool("b", "completed"), edit, turnEnd],
    });
    let f = await frame();
    expect(f).toContain("000005");
    expect(f).toContain("+10 −4");
    log.append(prompt);
    log.append(tool("c", "completed"));
    log.append(turnEnd);
    f = await frame();
    expect(f).toContain("000006");
    expect(readScores(path)[SID]?.tools).toBe(6);
  });

  test("a tool that finishes after the turn's write is saved at the next turn end, with no new score", async () => {
    const path = tempScore();
    const running = {
      type: "tool_call",
      sessionId: SID,
      toolCallId: "b",
      title: "Read b.ts",
      status: "in_progress",
    } as never;
    const { log } = await mountApp({
      width: 180,
      height: 40,
      layout: OPEN,
      score: { path },
      events: [prompt, tool("a", "completed"), running],
    });
    log.append(turnEnd);
    expect(readScores(path)[SID]?.last?.map((r) => r.name)).toEqual(["Read a.ts"]);
    log.append(tool("b", "completed"));
    log.append(turnEnd);
    expect(readScores(path)[SID]?.last?.map((r) => r.name)).toEqual(["Read b.ts", "Read a.ts"]);
  });

  test("a failed write is reported and the turn carries on", async () => {
    const errors: string[] = [];
    const { log, frame } = await mountApp({
      width: 180,
      height: 40,
      layout: OPEN,
      score: { path: "/dev/null/rig/score.json", onError: (m) => void errors.push(m) },
      events: [prompt, tool("a", "completed")],
    });
    log.append(turnEnd);
    expect(await frame()).toContain("000001");
    expect(errors.length).toBe(1);
  });
});

describe("your move in the ticker column", () => {
  const reply =
    'Pushed.\n\nYour move:\n1. Run `rig` in a new pane\n2. Visual check 1: observer band shows "ready"\n3. /quit; tell me if a server stays up';
  const finished = [
    { type: "user_prompt", sessionId: SID, text: "go" },
    { type: "message_chunk", sessionId: SID, role: "agent", messageId: "a1", text: reply },
    { type: "turn_end", sessionId: SID, stopReason: "end_turn" },
  ] as never;
  /** The tray's band, in compact (`1/3`) or thread (`1 of 3`) form; the input hint doesn't match. */
  const BAND = /›\s+your move/;
  const COLUMN = 26;
  const settled = async (app: Awaited<ReturnType<typeof mountApp>>) =>
    (await app.frameWhere((f) => BAND.test(f))).split("\n");

  test("from the ticker's width it sits in the column, over the 1UP box, not in the thread", async () => {
    const app = await mountApp({ width: 160, height: 48, layout: OPEN, events: finished });
    const lines = await settled(app);
    const band = lines.findIndex((l) => BAND.test(l));
    expect(BAND.test((lines[band] ?? "").slice(0, COLUMN))).toBe(true);
    expect(lines[band]).toContain("1/3");
    const stepRows = lines.filter((l) => l.includes("Run rig"));
    expect(stepRows.length).toBe(1);
    expect((stepRows[0] ?? "").indexOf("Run rig")).toBeLessThan(COLUMN);
    expect(lines.some((l) => BAND.test(l.slice(COLUMN)))).toBe(false);
    // The tray docks directly above the 1UP box (the column's last box, level with the prompt);
    // the spare room sits between the ticker heading and the tray.
    const heading = lines.findIndex((l) => /^ *ticker ╱/.test(l));
    expect(heading).toBeGreaterThan(-1);
    expect(band).toBeGreaterThan(heading + 1);
    expect(lines[band - 1]?.slice(0, COLUMN).trim()).toBe("");
    const oneUp = lines.findIndex((l) => l.slice(0, COLUMN).includes("1UP"));
    expect(oneUp).toBeGreaterThan(band);
    expect(lines.findIndex((l) => l.includes("Ask Claude"))).toBe(oneUp);
    // The tray's last step row sits flush against the foot, whose first row is the box's top edge.
    const lastStep = lines
      .slice(0, oneUp)
      .findLastIndex((l) => l.slice(0, COLUMN).includes("stays up"));
    expect(lastStep).toBe(oneUp - 2);
  });

  test("below the ticker's width it sits in the thread above the input, as before", async () => {
    const app = await mountApp({ width: 120, height: 48, layout: OPEN, events: finished });
    const lines = await settled(app);
    const band = lines.findIndex((l) => BAND.test(l));
    expect(lines[band]).toContain("1 of 3");
    expect(lines.findIndex((l) => l.includes("Ask Claude"))).toBeGreaterThan(band);
    expect(lines.join("\n")).not.toMatch(/ticker ╱/);
  });

  test("focus and the lit step survive a resize across the ticker's width", async () => {
    const app = await mountApp({ width: 160, height: 48, layout: OPEN, events: finished });
    await settled(app);
    app.setup.mockInput.pressArrow("down");
    expect(await app.frame()).toContain("2/3");
    app.setup.resize(120, 48);
    let f = await app.frame();
    expect(f).toContain("2 of 3");
    expect(f).toContain("esc hide");
    app.setup.resize(160, 48);
    f = await app.frame();
    expect(f).toContain("2/3");
    app.setup.mockInput.pressArrow("down");
    expect(await app.frame()).toContain("3/3");
  });

  test("hidden with esc it stays hidden in the column; ctrl+y brings it back there", async () => {
    const app = await mountApp({ width: 160, height: 48, layout: OPEN, events: finished });
    await settled(app);
    app.pressEsc();
    let f = await app.frame();
    expect(BAND.test(f)).toBe(false);
    expect(f).toContain("ctrl+y your move");
    app.setup.mockInput.pressKey("y", { ctrl: true });
    f = await app.frame();
    const band = f.split("\n").find((l) => BAND.test(l)) ?? "";
    expect(BAND.test(band.slice(0, COLUMN))).toBe(true);
  });

  test("with no tools yet the tray replaces the scanner lane", async () => {
    const app = await mountApp({
      width: 160,
      height: 48,
      layout: OPEN,
      motion: true,
      events: finished,
    });
    const lines = await settled(app).then((all) => all.map((l) => l.slice(0, COLUMN)));
    const top = lines.findIndex((l) => /^ *ticker ╱/.test(l));
    const band = lines.findIndex((l) => BAND.test(l));
    expect(top).toBeGreaterThan(-1);
    // Between the label and the band: no lane, no prompt text.
    const lane = lines.slice(top + 1, band).join("\n");
    expect(lane).not.toContain("INSERT PROMPT");
    expect(lane).not.toContain("╱");
    expect(lane).not.toContain("█");
  });
});

describe("ctrl+e", () => {
  const body = [
    { type: "user_prompt" as const, sessionId: SID, text: "go" },
    {
      type: "tool_call" as const,
      sessionId: SID,
      toolCallId: "t1",
      title: "Bash ls",
      toolName: "Bash",
      kind: "execute",
      status: "completed" as const,
      content: [{ type: "text" as const, text: "BODYMARK" }],
    },
  ];

  test("in the input it moves to the end of the line and leaves the thread collapsed", async () => {
    const { setup, calls, frame } = await mountApp({ width: 160, height: 40, events: body });
    await setup.mockInput.typeText("abc");
    setup.mockInput.pressKey("a", { ctrl: true });
    setup.mockInput.pressKey("e", { ctrl: true });
    await setup.mockInput.typeText("X");
    expect(await frame()).not.toContain("BODYMARK");
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual(["abcX"]);
  });

  test("with the panel focused it still toggles the expanded view", async () => {
    const { setup, frame } = await mountApp({ width: 160, height: 40, events: body });
    expect(await frame()).not.toContain("BODYMARK");
    setup.mockInput.pressKey("p", { ctrl: true });
    setup.mockInput.pressKey("e", { ctrl: true });
    expect(await frame()).toContain("BODYMARK");
  });
});
