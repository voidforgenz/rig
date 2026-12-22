import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../src/state/events.ts";
import { GUTTER } from "../../../src/ui/theme/spacing.ts";
import { createTheme } from "../../../src/ui/theme/theme.ts";
import { mountApp, permission, SID } from "../../support/ui.tsx";

function hex(rgba: { buffer: ArrayLike<number> } | undefined): string | undefined {
  const b = rgba?.buffer;
  if (!b) return undefined;
  return `#${[b[0], b[1], b[2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`;
}

const question = (multiSelect = false): RigEventBody => ({
  type: "question",
  sessionId: SID,
  toolCallId: "q1",
  message: "Which database?",
  questions: [
    {
      fieldId: "question_0",
      header: "DB",
      text: "Which database?",
      multiSelect,
      choices: [
        { value: "Postgres", label: "Postgres", description: "relational, battle-tested" },
        { value: "SQLite", label: "SQLite" },
      ],
      customFieldId: "question_0_custom",
    },
  ],
});

const plan: RigEventBody = {
  type: "permission_request",
  sessionId: SID,
  toolCallId: "p1",
  title: "Approve Plan",
  toolKind: "switch_mode",
  content: [{ type: "text", text: "## Plan\n\nStep one: move the hook." }],
  isPlanApproval: true,
  options: [
    { optionId: "exit-plan-default", name: "Yes, manually approve edits", kind: "allow_once" },
    { optionId: "exit-plan-auto", name: "Yes, auto mode", kind: "allow_once" },
    { optionId: "reject", name: "No, keep planning", kind: "reject_once" },
  ],
};

describe("question window", () => {
  test("shows the header, choices with descriptions and Other; a digit answers", async () => {
    const { setup, log, calls, frame } = await mountApp();
    log.append(question());
    const f = await frame();
    expect(f).toContain("question · DB");
    expect(f).toContain("Which database?");
    expect(f).toContain("1. Postgres");
    expect(f).toContain("relational, battle-tested");
    expect(f).toContain("3. Other");
    await setup.mockInput.typeText("2");
    expect(calls.answers).toEqual([
      ["q1", { action: "accept", content: { question_0: "SQLite" } }],
    ]);
  });

  const flagged: RigEventBody = {
    type: "tool_call",
    sessionId: SID,
    toolCallId: "t1",
    toolName: "Bash",
    kind: "execute",
    title: "Delete",
    status: "completed",
    rawInput: { command: "rm -rf dist" },
  };

  test("after ctrl+p, esc goes back to the question that had focus", async () => {
    const { setup, log, calls, frame, pressEsc, walkPanelTo } = await mountApp({ height: 50 });
    log.appendAll([{ type: "user_prompt", sessionId: SID, text: "go" }, flagged, question()]);
    await frame();
    setup.mockInput.pressKey("p", { ctrl: true });
    expect(await walkPanelTo("✕ Deletes files")).toContain("› ✕ Deletes files");
    pressEsc();
    await frame();
    await setup.mockInput.typeText("2");
    expect(calls.answers[0]?.[1]).toEqual({ action: "accept", content: { question_0: "SQLite" } });
  });

  test("after ctrl+p, tab goes to the question", async () => {
    const { setup, log, calls, frame } = await mountApp({ height: 50 });
    log.appendAll([{ type: "user_prompt", sessionId: SID, text: "go" }, flagged, question()]);
    await frame();
    setup.mockInput.pressKey("p", { ctrl: true });
    await frame();
    setup.mockInput.pressTab();
    await frame();
    await setup.mockInput.typeText("2");
    expect(calls.answers[0]?.[1]).toEqual({ action: "accept", content: { question_0: "SQLite" } });
  });

  test("arrows move the cursor and enter picks", async () => {
    const { setup, log, calls } = await mountApp();
    log.append(question());
    await setup.renderOnce();
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    expect(calls.answers[0]?.[1]).toEqual({ action: "accept", content: { question_0: "SQLite" } });
  });

  test("Other opens a text line; enter sends the typed answer", async () => {
    const { setup, log, calls, frame } = await mountApp();
    log.append(question());
    await frame();
    await setup.mockInput.typeText("3");
    await setup.mockInput.typeText("DuckDB");
    expect(await frame()).toContain("DuckDB");
    setup.mockInput.pressEnter();
    expect(calls.answers).toEqual([
      ["q1", { action: "accept", content: { question_0_custom: "DuckDB" } }],
    ]);
  });

  test("multi-select: space toggles a box, enter submits", async () => {
    const { setup, log, calls, frame } = await mountApp();
    log.append(question(true));
    await frame();
    await setup.mockInput.typeText(" ");
    expect(await frame()).toContain("[x] Postgres");
    setup.mockInput.pressEnter();
    expect(calls.answers[0]?.[1]).toEqual({
      action: "accept",
      content: { question_0: ["Postgres"] },
    });
  });

  test("x declines", async () => {
    const { setup, log, calls, frame } = await mountApp();
    log.append(question());
    await frame();
    await setup.mockInput.typeText("x");
    expect(calls.answers).toEqual([["q1", { action: "decline" }]]);
  });
});

describe("plan window", () => {
  test("shows the plan text and numbered options; a digit answers", async () => {
    const { setup, log, calls, frameWhere } = await mountApp();
    log.append(plan);
    const f = await frameWhere((frame) => frame.includes("Step one: move the hook."));
    expect(f).toContain("plan · approve to start");
    expect(f).toContain("Step one: move the hook.");
    expect(f).toContain("[1] Yes, manually approve edits");
    expect(f).toContain("[3] No, keep planning");
    await setup.mockInput.typeText("3");
    expect(calls.permissions).toEqual([["p1", "reject"]]);
  });
});

describe("mode and model", () => {
  test("shift+tab cycles the permission mode", async () => {
    const { setup, calls } = await mountApp();
    setup.mockInput.pressTab({ shift: true });
    expect(calls.configs).toEqual([["mode", "plan"]]);
  });

  test("shift+tab cycles under the kitty keyboard protocol (Ghostty, kitty)", async () => {
    const { setup, calls } = await mountApp({ kittyKeyboard: true });
    setup.mockInput.pressTab({ shift: true });
    expect(calls.configs).toEqual([["mode", "plan"]]);
  });

  // Raw bytes, not mockInput: `\e[Z` is what some terminals send (cat -v `^[[Z`, in and out
  // of tmux); the others are tmux extended-keys (csi-u, xterm modifyOtherKeys) encodings.
  for (const [label, bytes, kitty] of [
    ["ESC [ Z (legacy back-tab)", "\x1b[Z", false],
    ["ESC [ Z with kitty parsing on", "\x1b[Z", true],
    ["CSI u 9;2u", "\x1b[9;2u", true],
    ["modifyOtherKeys 27;2;9~", "\x1b[27;2;9~", false],
    ["modifyOtherKeys 27;2;9~ with kitty parsing on", "\x1b[27;2;9~", true],
  ] as const) {
    test(`shift+tab bytes cycle the mode: ${label}`, async () => {
      const { setup, calls } = await mountApp({ kittyKeyboard: kitty });
      setup.renderer.stdin.emit("data", Buffer.from(bytes));
      await setup.renderOnce();
      expect(calls.configs).toEqual([["mode", "plan"]]);
    });
  }

  test("shift+tab cycles from auto back to manual", async () => {
    const { setup, calls, log } = await mountApp();
    log.append({
      type: "config_options",
      sessionId: SID,
      configOptions: [
        {
          id: "mode",
          name: "Mode",
          currentValue: "auto",
          options: [
            { value: "default", name: "Manual" },
            { value: "acceptEdits", name: "Accept edits" },
            { value: "plan", name: "Plan" },
            { value: "auto", name: "Auto" },
            { value: "bypassPermissions", name: "Bypass" },
          ],
        },
      ],
    });
    setup.mockInput.pressTab({ shift: true });
    expect(calls.configs).toEqual([["mode", "default"]]);
  });

  // Mode label colours: Manual muted, Accept edits accent, Plan ok, Auto warn,
  // Bypass danger. The model name stays subtle.
  const theme = createTheme("dark", "truecolor");
  for (const [value, name, token] of [
    ["default", "Manual", "muted"],
    ["acceptEdits", "Accept edits", "accent"],
    ["plan", "Plan", "ok"],
    ["auto", "Auto", "warn"],
    ["bypassPermissions", "Bypass", "danger"],
  ] as const) {
    test(`the ${name} mode label is coloured ${token}`, async () => {
      const { setup, log, frame } = await mountApp();
      log.append({
        type: "config_options",
        sessionId: SID,
        configOptions: [
          {
            id: "model",
            name: "Model",
            currentValue: "opus",
            options: [{ value: "opus", name: "Opus 5.5" }],
          },
          {
            id: "mode",
            name: "Mode",
            currentValue: value,
            options: [
              { value: "default", name: "Manual" },
              { value: "acceptEdits", name: "Accept edits" },
              { value: "plan", name: "Plan" },
              { value: "auto", name: "Auto" },
              { value: "bypassPermissions", name: "Bypass" },
            ],
          },
        ],
      });
      await frame();
      const spans = setup.captureSpans().lines.flatMap((l) => l.spans);
      const fgOf = (text: string) => hex(spans.findLast((s) => s.text.includes(text))?.fg);
      expect(fgOf(name)).toBe(theme[token]);
      expect(fgOf("Opus 5.5")).toBe(theme.muted);
    });
  }

  test("ctrl+l opens the model picker; enter applies the highlighted model", async () => {
    const { setup, calls, frame } = await mountApp();
    setup.mockInput.pressKey("l", { ctrl: true });
    const f = await frame();
    expect(f).toMatch(new RegExp(`^ {${GUTTER + 1}}› {2}model(?!\\w)`, "m"));
    expect(f).toContain("Sonnet 5.5");
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    expect(calls.configs).toEqual([["model", "sonnet"]]);
    expect(await frame()).not.toContain("Sonnet 5.5");
  });

  test("/mode opens the mode picker", async () => {
    const { setup, calls, frame } = await mountApp();
    await setup.mockInput.typeText("/mode");
    setup.mockInput.pressEnter();
    expect(await frame()).toMatch(new RegExp(`^ {${GUTTER + 1}}› {2}mode(?!\\w)`, "m"));
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    expect(calls.configs).toEqual([["mode", "plan"]]);
    expect(calls.prompts).toEqual([]);
  });

  test("esc closes a picker without changing anything", async () => {
    const { setup, calls, frame, pressEsc } = await mountApp();
    setup.mockInput.pressKey("l", { ctrl: true });
    await frame();
    pressEsc();
    expect(await frame()).not.toContain("Sonnet 5.5");
    expect(calls.configs).toEqual([]);
  });
});

describe("slash commands", () => {
  const commands: RigEventBody = {
    type: "commands",
    sessionId: SID,
    commands: [
      { name: "compact", description: "Compact the conversation" },
      { name: "context", description: "Show context usage" },
    ],
  };

  test("typing / lists matching commands with descriptions", async () => {
    const { setup, frame } = await mountApp({ events: [commands] });
    await setup.mockInput.typeText("/comp");
    const f = await frame();
    expect(f).toContain("/compact");
    expect(f).toContain("Compact the conversation");
    expect(f).not.toContain("/context");
  });

  test("the popup has a COMMANDS band with the count and aligned columns", async () => {
    const { setup, frame } = await mountApp({ events: [commands] });
    await setup.mockInput.typeText("/c");
    const f = await frame();
    expect(f).toMatch(/COMMANDS\s+\d+/);
    const lines = f.split("\n");
    const col = (name: string, desc: string) => {
      const line = lines.find((l) => l.includes(`/${name} `)) ?? "";
      return line.indexOf(desc);
    };
    expect(col("clear", "Fresh session")).toBe(col("compact", "Compact the conversation"));
    // `rig` sits at the right edge of the popup, just before the panel's rule.
    expect(lines.find((l) => l.includes("/clear "))).toMatch(/ +rig {1,2}│/);
  });

  test("tab completes the highlighted name; enter sends it", async () => {
    const { setup, calls, frame } = await mountApp({ events: [commands] });
    await setup.mockInput.typeText("/co");
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressTab();
    expect(await frame()).toContain("/context ");
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual(["/context"]);
  });

  test("enter on a partial name sends the highlighted command", async () => {
    const { setup, calls } = await mountApp({ events: [commands] });
    await setup.mockInput.typeText("/comp");
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual(["/compact"]);
  });

  test("the popup opens for a /word mid-sentence", async () => {
    const { setup, frame } = await mountApp({ events: [commands] });
    await setup.mockInput.typeText("can you /comp");
    expect(await frame()).toContain("Compact the conversation");
  });

  test("mid-sentence, enter completes the word and leaves sending to the user", async () => {
    const { setup, calls, frame } = await mountApp({ events: [commands] });
    await setup.mockInput.typeText("can you /comp");
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual([]);
    expect(await frame()).toContain("can you /compact ");
    await setup.mockInput.typeText("now");
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual(["can you /compact now"]);
  });

  test("a command first with words after it completes on enter instead of dropping them", async () => {
    const { setup, calls, frame } = await mountApp({ events: [commands] });
    await setup.mockInput.typeText("/comp");
    await setup.mockInput.typeText(" it");
    // Back to the end of the word, before ' it'.
    for (let i = 0; i < 3; i++) setup.mockInput.pressArrow("left");
    await frame();
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual([]);
    expect(await frame()).toContain("/compact it");
  });

  test("tab completes mid-sentence in place", async () => {
    const { setup, frame } = await mountApp({ events: [commands] });
    await setup.mockInput.typeText("please /co");
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressTab();
    expect(await frame()).toContain("please /context ");
  });

  test("the hint says enter completes while the popup is open mid-sentence", async () => {
    const { setup, frame } = await mountApp({ events: [commands] });
    await setup.mockInput.typeText("hey /co");
    expect(await frame()).toContain("enter complete");
  });

  test("agent commands light up mid-sentence; rig commands only first", async () => {
    const theme = createTheme("dark", "truecolor");
    const { setup, frame } = await mountApp({ events: [commands] });
    await setup.mockInput.typeText("/model then /compact and /reload x");
    await frame();
    const spans = setup.captureSpans().lines.flatMap((l) => l.spans);
    const fgOf = (text: string) => hex(spans.find((s) => s.text === text)?.fg);
    expect(fgOf("/model")).toBe(theme.accent);
    expect(fgOf("/compact")).toBe(theme.accent);
    expect(spans.some((s) => s.text === "/reload")).toBe(false);
  });

  test("/clear is handled by Rig, not sent", async () => {
    const { setup, calls } = await mountApp({ events: [commands] });
    await setup.mockInput.typeText("/clear");
    setup.mockInput.pressEnter();
    expect(calls.clears).toBe(1);
    expect(calls.prompts).toEqual([]);
  });

  test("/close closes an idle tab at once, and asks first while a turn runs", async () => {
    const { setup, calls, log, frame } = await mountApp();
    await setup.mockInput.typeText("/close");
    setup.mockInput.pressEnter();
    expect(calls.closes).toBe(1);

    log.append({ type: "user_prompt", sessionId: SID, text: "go" });
    await setup.mockInput.typeText("/close");
    setup.mockInput.pressEnter();
    expect(await frame()).toContain("Close this tab?");
    expect(calls.closes).toBe(1);
    await setup.mockInput.typeText("y");
    expect(calls.closes).toBe(2);
  });
});

describe("handoff", () => {
  test("ctrl+g drafts; the draft is editable and enter continues with it", async () => {
    const { setup, calls, frameWhere } = await mountApp({ handoffDraft: "Read src/a.ts first." });
    setup.mockInput.pressKey("g", { ctrl: true });
    const f = await frameWhere((frame) => frame.includes("Read src/a.ts first."));
    expect(f).toMatch(new RegExp(`^ {${GUTTER + 1}}› {2}handoff · clear and continue `, "m"));
    expect(calls.handoffs).toBe(1);
    await setup.mockInput.typeText(" Then fix it.");
    setup.mockInput.pressEnter();
    expect(calls.continues).toEqual(["Read src/a.ts first. Then fix it."]);
    expect(calls.prompts).toEqual([]);
  });

  test("esc discards the draft", async () => {
    const { setup, calls, frameWhere, pressEsc } = await mountApp({ handoffDraft: "Draft" });
    await setup.mockInput.typeText("/handoff");
    setup.mockInput.pressEnter();
    await frameWhere((frame) => frame.includes("handoff") && frame.includes("Draft"));
    pressEsc();
    const f = await frameWhere((frame) => !frame.includes("handoff"));
    expect(f).not.toContain("handoff");
    expect(calls.continues).toEqual([]);
  });
});

describe("tabs", () => {
  test("the tab bar shows every tab; a background permission gets a ! badge", async () => {
    const { addTab, tabs, frame } = await mountApp();
    const second = addTab("t2", "s2");
    tabs.select("t1");
    second.log.append({ ...permission("bg"), sessionId: "s2" } as RigEventBody);
    const f = await frame();
    expect(f).toContain("1 claude");
    expect(f).toContain("2 claude !");
    expect(f).toContain("! 2 claude · pnpm prisma");
  });

  test("alt+digit jumps to a tab and alt+arrows cycle", async () => {
    const { setup, addTab, tabs } = await mountApp();
    addTab("t2", "s2");
    setup.mockInput.pressKey("1", { meta: true });
    expect(tabs.active()?.id).toBe("t1");
    setup.mockInput.pressArrow("right", { meta: true });
    expect(tabs.active()?.id).toBe("t2");
    setup.mockInput.pressArrow("right", { meta: true });
    expect(tabs.active()?.id).toBe("t1");
  });

  test("switching tabs shows that tab's transcript", async () => {
    const { addTab, tabs, frame } = await mountApp({
      events: [{ type: "user_prompt", sessionId: SID, text: "first tab prompt" }],
    });
    addTab("t2", "s2", [{ type: "user_prompt", sessionId: "s2", text: "second tab prompt" }]);
    let f = await frame();
    expect(f).toContain("second tab prompt");
    tabs.select("t1");
    f = await frame();
    expect(f).toContain("first tab prompt");
    expect(f).not.toContain("second tab prompt");
  });

  test("ctrl+n lists New session and past sessions; enter opens the choice", async () => {
    const { setup, calls, frameWhere } = await mountApp({
      sessions: [
        { sessionId: "old-1", title: "Fix login bug", updatedAt: "2026-11-01T10:00:00Z" },
        { sessionId: "old-2", title: "Write README" },
      ],
    });
    setup.mockInput.pressKey("n", { ctrl: true });
    const f = await frameWhere((frame) => frame.includes("Fix login bug"));
    expect(f).toMatch(new RegExp(`^ {${GUTTER + 1}}› {2}new tab `, "m"));
    expect(f).toContain("New session");
    expect(f).toContain("Write README");
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    expect(calls.resumes).toEqual(["old-1"]);

    setup.mockInput.pressKey("n", { ctrl: true });
    await frameWhere((frame) => frame.includes("Fix login bug"));
    setup.mockInput.pressEnter();
    expect(calls.newTabs).toBe(1);
  });

  test("ctrl+t is left to the terminal (Ghostty uses it for its own tabs)", async () => {
    const { setup, frame } = await mountApp();
    setup.mockInput.pressKey("t", { ctrl: true });
    expect(await frame()).not.toContain("new tab");
  });
});
