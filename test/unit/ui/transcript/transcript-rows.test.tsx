import { describe, expect, test } from "bun:test";
import { createEventLog } from "../../../../src/state/event-log.ts";
import type { RigEventBody } from "../../../../src/state/events.ts";
import { clip, clockSpan, elapsed } from "../../../../src/text/format.ts";
import { createSessionView } from "../../../../src/ui/session-view.ts";
import { MODEL_AND_MODE, mountApp, SID } from "../../../support/ui.tsx";

describe("persistence rows", () => {
  const request = {
    type: "permission_request" as const,
    sessionId: SID,
    toolCallId: "gone",
    title: "rm -rf dist",
    content: [],
    isPlanApproval: false,
    options: [{ optionId: "allow", name: "Allow", kind: "allow_once" as const }],
    at: 1,
  };
  const question = {
    type: "question" as const,
    sessionId: SID,
    toolCallId: "q",
    message: "Which one?",
    questions: [],
    at: 1,
  };

  test("a config warning shows as a notice row", async () => {
    const { frame } = await mountApp({
      events: [{ type: "notice", message: "config.toml line 2: health.tool_calls bad" }],
    });
    expect(await frame()).toContain("! config.toml line 2: health.tool_calls bad");
  });

  test("orphans are listed one per line, with the skipped-line count", async () => {
    const { frame } = await mountApp({
      events: [
        {
          type: "restored",
          sessionId: SID,
          items: [],
          orphans: [
            { kind: "permission", request, answered: true, optionId: "allow" },
            { kind: "question", request: question },
          ],
          skipped: 2,
        },
      ],
    });
    const f = await frame();
    expect(f).toContain("▸ saved Rig events with no match in this session's history");
    expect(f).toContain("permission: rm -rf dist → Allow");
    expect(f).toContain("question: Which one? → no answer recorded");
    expect(f).toContain("2 unreadable lines skipped");
  });

  test("only skipped lines: one line saying so", async () => {
    const { frame } = await mountApp({
      events: [{ type: "restored", sessionId: SID, items: [], orphans: [], skipped: 1 }],
    });
    const f = await frame();
    expect(f).toContain("▸ 1 unreadable line skipped in saved Rig events");
  });

  test("a restored question with no answer says so", async () => {
    const { frame } = await mountApp({
      events: [
        { type: "tool_call", sessionId: SID, toolCallId: "q", title: "Ask", status: "completed" },
        {
          type: "restored",
          sessionId: SID,
          items: [{ kind: "question", anchor: "q", request: question }],
          orphans: [],
          skipped: 0,
        },
      ],
    });
    expect(await frame()).toContain("· Ask Which one? no answer recorded");
  });
});

describe("one row per tool call", () => {
  const ask = {
    type: "tool_call",
    sessionId: SID,
    toolCallId: "q1",
    title: "Asking for your input",
    toolName: "AskUserQuestion",
    status: "pending",
  } as const;
  const search = (status: "pending" | "failed" | "completed") =>
    ({
      type: "tool_call",
      sessionId: SID,
      toolCallId: "s1",
      title: "Search src",
      status,
    }) as const;
  const request: RigEventBody = {
    type: "permission_request",
    sessionId: SID,
    toolCallId: "s1",
    title: "Search src",
    content: [],
    isPlanApproval: false,
    options: [
      { optionId: "allow", name: "Yes", kind: "allow_once" },
      { optionId: "reject", name: "No", kind: "reject_once" },
    ],
  };
  /** The thread rows for the tool, not its mentions in the side panel or tray. */
  const searchRows = (f: string) =>
    f.split("\n").filter((l) => /^ {2}\S Search src/.test(l)).length;

  test("a question hides its AskUserQuestion tool row", async () => {
    const { frame } = await mountApp({
      events: [
        ask,
        { type: "question", sessionId: SID, toolCallId: "q1", message: "Rename?", questions: [] },
      ],
    });
    const f = await frame();
    expect(f).toContain("· Ask Rename? waiting for you");
    expect(f).not.toContain("Asking for your input");
  });

  test("a permission shows on the tool's own row: waiting, then denied", async () => {
    const { log, frame } = await mountApp({ events: [search("pending"), request] });
    let f = await frame();
    expect(searchRows(f)).toBe(1);
    expect(f).toContain("◉ Search src");
    expect(f).toContain("waiting on you");
    log.append({
      type: "permission_outcome",
      sessionId: SID,
      toolCallId: "s1",
      optionId: "reject",
    });
    log.append(search("failed"));
    f = await frame();
    expect(searchRows(f)).toBe(1);
    expect(f).toContain("✗ Search src  No");
  });

  test("an allowed call shows its result", async () => {
    const { log, frame } = await mountApp({ events: [search("pending"), request] });
    log.append({ type: "permission_outcome", sessionId: SID, toolCallId: "s1", optionId: "allow" });
    log.append({ ...search("failed") });
    const f = await frame();
    expect(searchRows(f)).toBe(1);
    expect(f).toContain("✗ Search src  failed");
  });

  test("a permission with no tool row still shows", async () => {
    const { frame } = await mountApp({ events: [request] });
    expect(await frame()).toContain("· Search src waiting for you · 12s");
  });
});

describe("queued prompts", () => {
  test("show muted with a note until sent", async () => {
    const { setup, log, frame, theme } = await mountApp();
    log.append({ type: "prompt_queued", text: "fix the build" });
    let f = await frame();
    expect(f).toContain("queued · sends when the session starts");
    const spans = setup.captureSpans().lines.flatMap((l) => l.spans);
    const b = spans.find((s) => s.text.includes("fix the build"))?.fg?.buffer;
    expect(
      b && `#${[b[0], b[1], b[2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`,
    ).toBe(theme.muted);
    const [queued] = log.all().filter((e) => e.type === "prompt_queued");
    log.append({
      type: "user_prompt",
      sessionId: SID,
      text: "fix the build",
      queuedSeq: queued?.seq,
    });
    f = await frame();
    expect(f).toContain("│  fix the build");
    expect(f).not.toContain("queued");
  });
});

describe("MCP tool rows", () => {
  test("show the short name and the server", async () => {
    const { setup, frame, theme } = await mountApp({
      events: [
        {
          type: "tool_call",
          sessionId: SID,
          toolCallId: "w1",
          title: "mcp__plugin_example_code__Search",
          toolName: "mcp__plugin_example_code__Search",
          kind: "other",
          status: "completed",
          rawInput: { content_regex: "getToken", file_glob_patterns: ["src/**/*.ts"] },
          content: [{ type: "text", text: "src/a.ts" }],
        },
      ],
    });
    const f = await frame();
    expect(f).toContain("✓ Search  example_code");
    expect(f).not.toContain("mcp__");
    const spans = setup.captureSpans().lines.flatMap((l) => l.spans);
    const fgOf = (text: string) => {
      const b = spans.find((s) => s.text.includes(text))?.fg?.buffer;
      return (
        b && `#${[b[0], b[1], b[2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`
      );
    };
    expect(fgOf("example_code")).toBe(theme.muted);
    expect(fgOf("✓")).toBe(theme.ok);
  });
});

describe("transcript rows", () => {
  test("thought, question, compaction, cancelled turn, unrecognised, failed tool", async () => {
    const { frame } = await mountApp({
      events: [
        { type: "message_chunk", sessionId: SID, role: "thought", text: "weighing options" },
        { type: "question", sessionId: SID, toolCallId: "q1", message: "Rename?", questions: [] },
        {
          type: "compaction",
          sessionId: SID,
          toolCallId: "c",
          preTokens: 47115,
          postTokens: 14284,
        },
        { type: "turn_end", sessionId: SID, stopReason: "cancelled" },
        { type: "turn_end", sessionId: SID, stopReason: "end_turn" },
        {
          type: "unrecognised",
          sessionId: SID,
          source: "session/update:plan",
          reason: "x",
          raw: {},
        },
        {
          type: "tool_call",
          sessionId: SID,
          toolCallId: "t1",
          title: "Bash pnpm test",
          status: "failed",
        },
      ],
    });
    const f = await frame();
    expect(f).toContain("▸ thought");
    expect(f).not.toContain("weighing options");
    expect(f).toContain("· Ask Rename? waiting for you");
    expect(f).toContain("· compacted 47.1K → 14.3K tokens");
    expect(f).toMatch(/■ stopped/);
    expect(f).not.toContain("turn ended");
    expect(f).toContain("· unrecognised update (session/update:plan)");
    expect(f).toContain("✗ Bash pnpm test  failed");
  });

  test("ctrl+e expands thoughts and tool output: diffs, text and summaries", async () => {
    const { setup, frame } = await mountApp({
      events: [
        { type: "message_chunk", sessionId: SID, role: "thought", text: "weighing options" },
        {
          type: "tool_call",
          sessionId: SID,
          toolCallId: "t1",
          title: "Edit a.ts",
          status: "completed",
          content: [
            { type: "diff", path: "a.ts", oldText: "one\ntwo\n", newText: "one\nTWO\n" },
            { type: "text", text: "wrote a.ts" },
            { type: "other", summary: "image omitted" },
          ],
        },
      ],
    });
    let f = await frame();
    expect(f).toContain("✓ Edit a.ts  ▰▰ +1 −1");
    expect(f).not.toContain("wrote a.ts");

    // Ctrl+E is the input's end-of-line key; the expanded view toggles from the panel.
    setup.mockInput.pressKey("p", { ctrl: true });
    setup.mockInput.pressKey("e", { ctrl: true });
    f = await frame();
    expect(f).toContain("weighing options");
    expect(f).toContain("TWO");
    expect(f).toContain("wrote a.ts");
    expect(f).toContain("image omitted");
  });

  test("permission outcomes are recorded in the transcript", async () => {
    const { log, frame } = await mountApp();
    log.appendAll([
      {
        type: "permission_request",
        sessionId: SID,
        toolCallId: "p1",
        title: "rm -rf build",
        content: [],
        isPlanApproval: false,
        options: [{ optionId: "no", name: "Deny", kind: "reject_once" }],
      },
      { type: "permission_outcome", sessionId: SID, toolCallId: "p1", optionId: "no" },
    ]);
    expect(await frame()).toContain("· rm -rf build ✗ Deny");
  });
});

describe("peek", () => {
  test("up and down switch between subagents", async () => {
    const { setup, frame } = await mountApp({
      events: ["a", "b"].map((id) => ({
        type: "subagent" as const,
        sessionId: SID,
        childSessionId: id,
        agentType: `agent-${id}`,
        state: "running",
      })),
    });
    setup.mockInput.pressKey("o", { ctrl: true });
    expect(await frame()).toContain("peek · agent-b");
    setup.mockInput.pressArrow("up");
    expect(await frame()).toContain("peek · agent-a");
    setup.mockInput.pressArrow("down");
    expect(await frame()).toContain("peek · agent-b");
  });
});

describe("format", () => {
  test("elapsed switches to minutes", () => {
    expect(elapsed(12_400)).toBe("12s");
    expect(elapsed(102_000)).toBe("1m 42s");
  });

  test("clockSpan fits the 6-cell time column", () => {
    expect(clockSpan(12_400)).toBe("12s");
    expect(clockSpan(545_000)).toBe("9m 05s");
    expect(clockSpan(725_000)).toBe("12m");
    expect(clockSpan(65 * 60_000)).toBe("1h05");
  });

  test("clip shortens with an ellipsis and flattens whitespace", () => {
    expect(clip("a\n b", 10)).toBe("a b");
    expect(clip("abcdefgh", 5)).toBe("abcd…");
    expect(clip("abc", 0)).toBe("");
  });
});

describe("timeline rows", () => {
  const nodeFg = (
    setup: {
      captureSpans(): {
        lines: Array<{ spans: Array<{ text: string; fg?: { buffer: ArrayLike<number> } }> }>;
      };
    },
    glyph: string,
  ) => {
    const b = setup
      .captureSpans()
      .lines.flatMap((l) => l.spans)
      .find((sp) => sp.text.includes(glyph))?.fg?.buffer;
    return (
      b && `#${[b[0], b[1], b[2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`
    );
  };
  const lineWith = (f: string, text: string) => f.split("\n").find((l) => l.includes(text)) ?? "";

  test("a completed edit shows its tick bar and counts", async () => {
    const { frame } = await mountApp({
      events: [
        {
          type: "tool_call",
          sessionId: SID,
          toolCallId: "t1",
          title: "Edit a.ts",
          status: "completed",
          content: [
            {
              type: "diff",
              path: "a.ts",
              oldText: "one\ntwo\n",
              newText: "one\nTWO\nthree\n",
            },
          ],
        },
      ],
    });
    const line = lineWith(await frame(), "Edit");
    expect(line).toContain("✓ Edit");
    expect(line).toContain("▰▰▰ +2 −1");
  });

  test("a tool waiting on permission has the ◉ node", async () => {
    const { setup, frame, theme } = await mountApp({
      events: [
        {
          type: "tool_call",
          sessionId: SID,
          toolCallId: "s1",
          title: "Search src",
          status: "pending",
        },
        {
          type: "permission_request",
          sessionId: SID,
          toolCallId: "s1",
          title: "Search src",
          content: [],
          isPlanApproval: false,
          options: [{ optionId: "allow", name: "Yes", kind: "allow_once" }],
        },
      ],
    });
    expect(lineWith(await frame(), "Search")).toContain("◉ Search");
    expect(nodeFg(setup, "◉")).toBe(theme.warn);
  });

  test("a failed tool has a danger ✗ node", async () => {
    const { setup, frame, theme } = await mountApp({
      events: [
        {
          type: "tool_call",
          sessionId: SID,
          toolCallId: "t9",
          title: "Bash false",
          status: "failed",
        },
      ],
    });
    expect(lineWith(await frame(), "Bash false")).toContain("✗ Bash false");
    expect(nodeFg(setup, "✗")).toBe(theme.danger);
  });

  const search = (status: "pending" | "completed") =>
    ({ type: "tool_call", sessionId: SID, toolCallId: "s1", title: "Search src", status }) as const;
  const request: RigEventBody = {
    type: "permission_request",
    sessionId: SID,
    toolCallId: "s1",
    title: "Search src",
    content: [],
    isPlanApproval: false,
    options: [{ optionId: "allow", name: "Yes", kind: "allow_once" }],
  };

  test("a finished tool row starts two columns in with its glyph inline", async () => {
    const { frame } = await mountApp({ events: [search("completed")] });
    expect(lineWith(await frame(), "Search")).toMatch(/^ {2}✓ Search src/);
  });

  test("the waiting row keeps its band and puts its clock at the right end", async () => {
    const { setup, frame, theme } = await mountApp({
      logNow: () => 1_000,
      now: () => 1_000 + 725_000,
      events: [search("pending"), request],
    });
    const line = lineWith(await frame(), "Search");
    expect(line).toMatch(/^ {2}◉ Search src/);
    expect(line).toMatch(/waiting on you 12m\s*($|│)/);
    const y = (await frame()).split("\n").indexOf(line);
    const first = setup.captureSpans().lines[y]?.spans[0];
    expect(first?.bg && hexOf(first.bg)).toBe(theme.warnBand);
  });

  test("no row shows the timeline rail", async () => {
    const { frame } = await mountApp({
      events: [
        { type: "user_prompt", sessionId: SID, text: "go" },
        search("completed"),
        { type: "message_chunk", sessionId: SID, role: "agent", text: "one\n\ntwo" },
        { ...search("completed"), toolCallId: "s2" },
      ],
    });
    expect((await frame()).split("\n").filter((l) => /^ {7}│/.test(l))).toEqual([]);
  });
});

describe("turn structure", () => {
  const T0 = new Date(2026, 10, 12, 16, 41).getTime();
  const END = T0 + 64_000;
  const prompt = (text: string): RigEventBody => ({ type: "user_prompt", sessionId: SID, text });
  const agent = (text: string): RigEventBody => ({
    type: "message_chunk",
    sessionId: SID,
    role: "agent",
    text,
  });
  const end = (stopReason: string): RigEventBody => ({
    type: "turn_end",
    sessionId: SID,
    stopReason,
  });
  const lines = (f: string) => f.split("\n");

  test("a finished turn ends on one done line", async () => {
    let now = T0;
    const { log, frame } = await mountApp({
      logNow: () => now,
      events: [prompt("fix it"), agent("all fixed")],
    });
    now = END;
    log.append(end("end_turn"));
    const row = lines(await frame()).find((l) => l.includes("✓ done")) ?? "";
    expect(row).toMatch(/^ {2}✓ done · 1m 04s\s*│/);
  });

  test("a refusal says refused", async () => {
    const { frame } = await mountApp({ events: [prompt("a"), end("refusal")] });
    expect(await frame()).toMatch(/^ {2}■ refused/m);
  });

  test("a sub-second turn's done row shows no duration", async () => {
    const { frame } = await mountApp({ events: [prompt("quick"), end("end_turn")] });
    const row = lines(await frame()).find((l) => l.includes(" done ")) ?? "";
    expect(row).toContain(" done ");
    expect(row).not.toContain("0s");
  });

  test("a cancelled turn says stopped, and a refusal says refused", async () => {
    const { frame } = await mountApp({
      events: [
        prompt("a"),
        end("cancelled"),
        prompt("b"),
        end("refusal"),
        prompt("c"),
        end("max_tokens"),
      ],
    });
    const f = await frame();
    expect(f).toContain(" stopped ");
    expect(f).toContain(" refused ");
    expect(f).toContain(" cut off ");
  });

  test("a running turn has no done row", async () => {
    const { frame } = await mountApp({ events: [prompt("a"), agent("working")] });
    const f = await frame();
    expect(f).not.toContain(" done ");
    expect(f).toContain("working");
  });

  test("changed files are counted under the done row", async () => {
    const diff = (path: string) => ({ type: "diff" as const, path, oldText: "a", newText: "b" });
    const tool = (id: string, path: string): RigEventBody => ({
      type: "tool_call",
      sessionId: SID,
      toolCallId: id,
      title: `Edit ${path}`,
      status: "completed",
      content: [diff(path)],
    });
    const { frame } = await mountApp({
      events: [
        prompt("go"),
        tool("e1", "a.ts"),
        tool("e2", "a.ts"),
        tool("e3", "b.ts"),
        end("end_turn"),
      ],
    });
    const row = lines(await frame()).find((l) => l.includes("done")) ?? "";
    expect(row).toMatch(/^ {2}✓ done( · [^·│]+)* · 2 files changed\s*│/);
    expect(lines(await frame()).filter((l) => l.includes("files changed"))).toHaveLength(1);
  });

  test("no files, no file count", async () => {
    const { frame } = await mountApp({ events: [prompt("a"), agent("b"), end("end_turn")] });
    expect(await frame()).not.toContain("files changed");
  });
});

describe("arrival motion", () => {
  const prose = (id: string, text: string, sessionId = SID): RigEventBody => ({
    type: "message_chunk",
    sessionId,
    role: "agent",
    messageId: id,
    text,
  });
  const WORDS = "alpha bravo charlie delta echo foxtrot golf";

  test("a restored transcript never flashes or types in", async () => {
    const events: RigEventBody[] = Array.from({ length: 50 }, (_, i) =>
      i % 2 === 0
        ? { type: "user_prompt", sessionId: SID, text: `prompt ${i}` }
        : prose(`m${i}`, `${WORDS} ${i}`),
    );
    const { frame, frameWhere, theme, setup } = await mountApp({
      motion: true,
      height: 80,
      events,
    });
    const screen = await frameWhere((f) => f.includes(`${WORDS} 49`));
    expect(screen).toContain(`${WORDS} 49`);
    const sel = setup
      .captureSpans()
      .lines.flatMap((l) => l.spans)
      .some((s) => s.bg && hexOf(s.bg) === theme.sel);
    expect(sel).toBe(false);
    await frame();
  });

  test("history replayed before the session is ready never flashes; later items do", async () => {
    const { frame, frameWhere, tabs, theme, setup } = await mountApp({ motion: true, height: 80 });
    // As the tab manager opens a resumed tab: a view with no session until session/load answers.
    const log = createEventLog({ now: () => 1_000 });
    tabs.add("t2", log, createSessionView(log, { schedule: (run) => run() }));
    tabs.selectIndex(1);
    await frame();
    log.appendAll(
      Array.from({ length: 50 }, (_, i) => {
        const body: RigEventBody =
          i % 2 === 0
            ? { type: "user_prompt", sessionId: "r", text: `prompt ${i}` }
            : prose(`m${i}`, `${WORDS} ${i}`, "r");
        return body;
      }),
    );
    await frame();
    log.append({ type: "session_ready", sessionId: "r", configOptions: MODEL_AND_MODE });
    // Each prompt's reply is on screen (markdown is parsed off the render clock).
    const count = (f: string, s: string) => f.split("\n").filter((l) => l.includes(s)).length;
    const screen = await frameWhere(
      (f) => count(f, "alpha") > 5 && count(f, "alpha") >= count(f, "│  prompt"),
    );
    const sel = () =>
      setup
        .captureSpans()
        .lines.filter((l) => l.spans.some((s) => s.bg && hexOf(s.bg) === theme.sel))
        .map((l) => l.spans.map((s) => s.text).join(""));
    expect(sel()).toEqual([]);
    const proseRows = screen.split("\n").filter((l) => l.includes("alpha"));
    expect(proseRows.length).toBeGreaterThanOrEqual(count(screen, "│  prompt"));
    for (const row of proseRows)
      expect(row).toMatch(/alpha bravo charlie delta echo foxtrot golf \d+/);
    log.append(prose("fresh", "brand new reply", "r"));
    await frame();
    expect(sel().some((l) => l.includes("brand"))).toBe(true);
  });

  test("a new message types in 14 cells a frame, then shows whole", async () => {
    const { frame, frameWhere, log, clock } = await mountApp({ motion: true });
    await frame();
    log.append(prose("fresh", WORDS));
    const first = await frameWhere((f) => f.includes(WORDS.slice(0, 14)));
    expect(first).toContain(WORDS.slice(0, 14));
    expect(first).not.toContain(WORDS.slice(0, 20));
    for (let i = 0; i < 8; i++) {
      clock.advance(90);
      await frame();
    }
    expect(await frameWhere((f) => f.includes(WORDS))).toContain(WORDS);
  });

  test("a new row flashes the selection band on its first frame", async () => {
    const { frame, log, theme, setup } = await mountApp({ motion: true });
    await frame();
    log.append({ type: "user_prompt", sessionId: SID, text: "hello there" });
    await frame();
    const row = setup
      .captureSpans()
      .lines.find((l) => l.spans.some((s) => s.text.includes("hello")));
    expect(row?.spans.some((s) => s.bg && hexOf(s.bg) === theme.sel)).toBe(true);
  });

  test("with motion off a new message shows at once with no band", async () => {
    const { frame, frameWhere, log, theme, setup } = await mountApp({ motion: false });
    await frame();
    log.append(prose("fresh", WORDS));
    expect(await frameWhere((f) => f.includes(WORDS))).toContain(WORDS);
    const flashed = setup
      .captureSpans()
      .lines.flatMap((l) => l.spans)
      .some((s) => s.bg && hexOf(s.bg) === theme.sel);
    expect(flashed).toBe(false);
  });

  test("items that arrived while another tab was shown do not flash on switching back", async () => {
    const { frame, addTab, tabs, theme, setup } = await mountApp({ motion: true });
    const second = addTab("t2", "s2");
    tabs.selectIndex(0);
    await frame();
    second.log.append({ type: "user_prompt", sessionId: "s2", text: "while hidden" });
    tabs.selectIndex(1);
    await frame();
    const flashed = setup
      .captureSpans()
      .lines.flatMap((l) => l.spans)
      .some((s) => s.bg && hexOf(s.bg) === theme.sel);
    expect(flashed).toBe(false);
  });
});

const hexOf = (c: { buffer: ArrayLike<number> }) =>
  `#${[0, 1, 2].map((i) => (c.buffer[i] ?? 0).toString(16).padStart(2, "0")).join("")}`;

describe("thread spacing", () => {
  const tool = (id: string, title: string, status = "completed"): RigEventBody =>
    ({ type: "tool_call", sessionId: SID, toolCallId: id, title, status }) as RigEventBody;
  const prompt = (text: string): RigEventBody => ({ type: "user_prompt", sessionId: SID, text });
  const agent = (text: string): RigEventBody => ({
    type: "message_chunk",
    sessionId: SID,
    role: "agent",
    text,
  });
  const end: RigEventBody = { type: "turn_end", sessionId: SID, stopReason: "end_turn" };
  /** The thread's rows from the first to the last with text, the side panel cut off (it starts at column 72). */
  const thread = (f: string, from: string, to: string) => {
    const rows = f.split("\n").map((l) => l.slice(0, 72).trim());
    const a = rows.findIndex((r) => r.includes(from));
    const b = rows.findIndex((r) => r.includes(to));
    return rows.slice(a, b + 1);
  };

  test("one blank row between blocks", async () => {
    const { frame } = await mountApp({
      events: [
        prompt("hello there"),
        tool("a", "git push", "failed"),
        tool("b", "git status", "failed"),
        agent("all done"),
        end,
      ],
    });
    const rows = thread(await frame(), "hello there", "✓ done");
    const blank = rows.map((r) => r === "");
    const at = (s: string) => rows.findIndex((r) => r.includes(s));
    expect(at("git status")).toBe(at("git push") + 1);
    expect(blank[at("git push") - 1]).toBe(true);
    expect(blank[at("git status") + 1]).toBe(true);
    expect(blank[at("✓ done") - 1]).toBe(true);
    expect(blank[at("✓ done") - 2]).toBe(false);
    expect(blank[at("git push") - 2]).toBe(false);
  });

  test("the done row has a blank row above it, even straight after a tool", async () => {
    const { frame } = await mountApp({ events: [tool("a", "git push", "failed"), end] });
    const rows = thread(await frame(), "git push", "done ·");
    expect(rows).toHaveLength(3);
    expect(rows[1]).toBe("");
  });

  test("a folded tool group is one block", async () => {
    const { frame } = await mountApp({
      events: [
        tool("a", "git push"),
        tool("b", "Read notes.md"),
        tool("c", "Write plan.md"),
        agent("reply"),
      ],
    });
    const rows = thread(await frame(), "3 steps", "CLAUDE");
    expect(rows[0]).toContain("3 steps");
    expect(rows[1]).toBe("");
    expect(rows[2]).not.toBe("");
  });

  test("blank row above the first item", async () => {
    const { frame } = await mountApp({ events: [tool("a", "git push")] });
    const rows = (await frame()).split("\n");
    const at = rows.findIndex((r) => r.includes("git push"));
    expect(at).toBeGreaterThan(0);
    expect((rows[at - 1] ?? "").slice(0, 72).trim()).toBe("");
  });
});
