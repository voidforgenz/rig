import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../src/state/events.ts";
import { mountApp, permission, SID } from "../../support/ui.tsx";

/** Screen cell of the first occurrence of `text` in the frame. */
function at(frame: string, text: string): { x: number; y: number } {
  const lines = frame.split("\n");
  const y = lines.findIndex((l) => l.includes(text));
  if (y < 0) throw new Error(`"${text}" not on screen`);
  return { x: (lines[y] as string).indexOf(text) + 1, y };
}

const prompt = (text: string): RigEventBody => ({ type: "user_prompt", sessionId: SID, text });
const question: RigEventBody = {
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
        { value: "Postgres", label: "Postgres" },
        { value: "SQLite", label: "SQLite" },
      ],
    },
  ],
};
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

describe("mouse: links in Claude's text", () => {
  const reply = (text: string): RigEventBody => ({
    type: "message_chunk",
    sessionId: SID,
    role: "agent",
    text,
  });
  /** Clicks are also selections: the test terminal has no clipboard. */
  const quiet = (setup: { renderer: { copyToClipboardOSC52: (t: string) => boolean } }) => {
    setup.renderer.copyToClipboardOSC52 = () => true;
  };

  test("clicking a link in Claude's text opens it", async () => {
    const { setup, calls, frameWhere } = await mountApp({
      events: [reply("Build report: https://claude.ai/artifact/BV5k")],
    });
    quiet(setup);
    const { x, y } = at(await frameWhere((f) => f.includes("artifact")), "artifact");
    await setup.mockMouse.click(x, y);
    expect(calls.urls).toEqual(["https://claude.ai/artifact/BV5k"]);
  });

  test("clicking a labelled link opens its url", async () => {
    const { setup, calls, frameWhere } = await mountApp({
      events: [reply("See [the mock](https://claude.ai/artifact/X) for it.")],
    });
    quiet(setup);
    const { x, y } = at(await frameWhere((f) => f.includes("mock")), "mock");
    await setup.mockMouse.click(x, y);
    expect(calls.urls).toEqual(["https://claude.ai/artifact/X"]);
  });

  test("clicking a link inside a list item opens its url", async () => {
    const { setup, calls, frameWhere } = await mountApp({
      events: [reply("Next:\n\n- read [the mock](https://claude.ai/artifact/L)\n- done")],
    });
    quiet(setup);
    const { x, y } = at(await frameWhere((f) => f.includes("mock")), "mock");
    await setup.mockMouse.click(x, y);
    expect(calls.urls).toEqual(["https://claude.ai/artifact/L"]);
  });

  test("a link that wraps opens from its second line", async () => {
    const url = `https://example.com/${"a".repeat(70)}/endpart`;
    const { setup, calls, frameWhere } = await mountApp({ events: [reply(`Long: ${url}`)] });
    quiet(setup);
    const { x, y } = at(await frameWhere((f) => f.includes("endpart")), "endpart");
    await setup.mockMouse.click(x, y);
    expect(calls.urls).toEqual([url]);
  });

  test("wide characters before a link don't shift the click", async () => {
    const { setup, calls, frameWhere } = await mountApp({
      events: [reply("日本語の https://claude.ai/artifact/Z")],
    });
    quiet(setup);
    const frame = await frameWhere((f) => f.includes("artifact"));
    const line = frame.split("\n").find((l) => l.includes("artifact")) ?? "";
    const col = Bun.stringWidth(line.slice(0, line.indexOf("artifact")));
    await setup.mockMouse.click(col + 1, frame.split("\n").indexOf(line));
    expect(calls.urls).toEqual(["https://claude.ai/artifact/Z"]);
  });

  const running: RigEventBody = {
    type: "subagent",
    sessionId: SID,
    childSessionId: "a",
    agentType: "agent-a",
    state: "running",
  };
  const said = (sessionId: string, text: string): RigEventBody => ({
    type: "message_chunk",
    sessionId,
    role: "agent",
    text,
  });
  const read = (sessionId: string): RigEventBody => ({
    type: "tool_call",
    sessionId,
    toolCallId: `read-${sessionId}`,
    toolName: "Read",
    kind: "read",
    title: "Read a.ts",
    status: "in_progress",
  });

  test("a link in the peek overlay opens", async () => {
    // The subagent still runs, but its text ended when it moved on to a tool.
    const { setup, calls, frameWhere } = await mountApp({
      events: [running, said("a", "See https://claude.ai/artifact/P"), read("a")],
    });
    quiet(setup);
    setup.mockInput.pressKey("o", { ctrl: true });
    const { x, y } = at(await frameWhere((f) => f.includes("artifact/P")), "artifact/P");
    await setup.mockMouse.click(x, y);
    expect(calls.urls).toEqual(["https://claude.ai/artifact/P"]);
  });

  test("a link ending text the running turn has moved on from opens", async () => {
    const { setup, calls, frameWhere } = await mountApp({
      events: [prompt("go"), said(SID, "See https://claude.ai/artifact/T"), read(SID)],
    });
    quiet(setup);
    const { x, y } = at(await frameWhere((f) => f.includes("artifact/T")), "artifact/T");
    await setup.mockMouse.click(x, y);
    expect(calls.urls).toEqual(["https://claude.ai/artifact/T"]);
  });

  test("a url still streaming at the end of the text opens only once more text arrives", async () => {
    // OpenTUI 0.9 draws a line that may still grow as plain text, so it is no link yet.
    const { setup, calls, frameWhere, log } = await mountApp({
      events: [running, said("a", "See https://claude.ai/artifact/P")],
    });
    quiet(setup);
    setup.mockInput.pressKey("o", { ctrl: true });
    const tail = at(await frameWhere((f) => f.includes("artifact/P")), "artifact/P");
    await setup.mockMouse.click(tail.x, tail.y);
    expect(calls.urls).toEqual([]);
    log.append(said("a", " for the mock."));
    const { x, y } = at(await frameWhere((f) => f.includes("the mock.")), "artifact/P");
    await setup.mockMouse.click(x, y);
    expect(calls.urls).toEqual(["https://claude.ai/artifact/P"]);
  });

  test("dragging off a link and back onto it opens nothing", async () => {
    const { setup, calls, frameWhere } = await mountApp({
      events: [reply("Build report: https://claude.ai/artifact/BV5k")],
    });
    quiet(setup);
    const { x, y } = at(await frameWhere((f) => f.includes("artifact")), "artifact");
    await setup.mockMouse.pressDown(x, y);
    await setup.mockMouse.moveTo(x - 10, y);
    await setup.mockMouse.moveTo(x, y);
    await setup.mockMouse.release(x, y);
    expect(calls.urls).toEqual([]);
  });

  test("clicking plain text in a bubble opens nothing", async () => {
    const { setup, calls, frameWhere } = await mountApp({
      events: [reply("Build report: https://claude.ai/artifact/BV5k")],
    });
    quiet(setup);
    const { x, y } = at(await frameWhere((f) => f.includes("report")), "report");
    await setup.mockMouse.click(x, y);
    expect(calls.urls).toEqual([]);
  });

  test("drag-selecting across a link opens nothing", async () => {
    const { setup, calls, frameWhere } = await mountApp({
      events: [reply("Build report: https://claude.ai/artifact/BV5k done")],
    });
    const copied: string[] = [];
    setup.renderer.copyToClipboardOSC52 = (text: string) => {
      copied.push(text);
      return true;
    };
    const from = at(await frameWhere((f) => f.includes("report")), "report");
    const to = at(await frameWhere((f) => f.includes("done")), "done");
    await setup.mockMouse.drag(from.x, from.y, to.x, to.y);
    expect(calls.urls).toEqual([]);
    expect(copied.length).toBe(1);
  });
});

describe("mouse: answering", () => {
  test("clicking a question option picks it", async () => {
    const { setup, log, calls, frame } = await mountApp();
    log.append(question);
    const { x, y } = at(await frame(), "2. SQLite");
    await setup.mockMouse.click(x, y);
    expect(calls.answers).toEqual([
      ["q1", { action: "accept", content: { question_0: "SQLite" } }],
    ]);
  });

  test("clicking a question option works while focus is in the input", async () => {
    const { setup, log, calls, frame } = await mountApp();
    await setup.mockInput.typeText("draft");
    log.append(question);
    const { x, y } = at(await frame(), "1. Postgres");
    await setup.mockMouse.click(x, y);
    expect(calls.answers[0]?.[1]).toEqual({
      action: "accept",
      content: { question_0: "Postgres" },
    });
  });

  test("clicking a permission option answers with it", async () => {
    const { setup, log, calls, frame } = await mountApp();
    log.append(permission("tc1"));
    const { x, y } = at(await frame(), "Deny");
    await setup.mockMouse.click(x, y);
    expect(calls.permissions).toEqual([["tc1", "reject"]]);
  });

  test("clicking a row in the model picker applies it", async () => {
    const { setup, calls, frame } = await mountApp();
    setup.mockInput.pressKey("l", { ctrl: true });
    const { x, y } = at(await frame(), "Sonnet 5.5");
    await setup.mockMouse.click(x, y);
    expect(calls.configs).toEqual([["model", "sonnet"]]);
  });
});

describe("mouse: focus", () => {
  test("clicking the input takes focus back from the panel", async () => {
    const { setup, calls, walkPanelTo } = await mountApp({
      height: 50,
      events: [prompt("go"), flagged],
    });
    setup.mockInput.pressKey("p", { ctrl: true });
    const f = await walkPanelTo("✕ Deletes files");
    expect(f).toContain("› ✕ Deletes files");
    const { x, y } = at(f, "Ask Claude");
    await setup.mockMouse.click(x, y);
    await setup.mockInput.typeText("hi");
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual(["hi"]);
  });

  test("clicking the docked window focuses it", async () => {
    const { setup, log, calls, frame } = await mountApp();
    await setup.mockInput.typeText("draft");
    log.append(question);
    const { x, y } = at(await frame(), "question · DB");
    await setup.mockMouse.click(x, y);
    await setup.mockInput.typeText("2");
    expect(calls.answers[0]?.[1]).toEqual({ action: "accept", content: { question_0: "SQLite" } });
  });

  test("clicking a risk flag jumps to its row", async () => {
    const filler = Array.from({ length: 60 }, (_, i) => prompt(`filler ${i}`));
    const { setup, frame } = await mountApp({
      height: 50,
      events: [prompt("start"), flagged, ...filler],
    });
    const f = await frame();
    expect(f).not.toContain("Delete build output");
    const { x, y } = at(f, "✕ Deletes files");
    await setup.mockMouse.click(x, y);
    await frame();
    expect(await frame()).toContain("Delete build output");
  });
});

function hex(rgba: { buffer: ArrayLike<number> } | undefined): string | undefined {
  const b = rgba?.buffer;
  if (!b) return undefined;
  return `#${[b[0], b[1], b[2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`;
}

describe("mouse: hover", () => {
  /** Background of the span holding `text`, after a render. */
  const bgOf = async (setup: Awaited<ReturnType<typeof mountApp>>["setup"], text: string) => {
    await setup.renderOnce();
    const span = setup
      .captureSpans()
      .lines.flatMap((l) => l.spans)
      .find((s) => s.text.includes(text));
    return hex(span?.bg);
  };

  test("the row under the pointer is highlighted, and not once it leaves", async () => {
    const { setup, log, frame, theme } = await mountApp();
    log.append(question);
    const { x, y } = at(await frame(), "2. SQLite");
    expect(await bgOf(setup, "2. SQLite")).not.toBe(theme.hover);
    await setup.mockMouse.moveTo(x, y);
    expect(await bgOf(setup, "2. SQLite")).toBe(theme.hover);
    await setup.mockMouse.moveTo(1, 1);
    expect(await bgOf(setup, "2. SQLite")).not.toBe(theme.hover);
  });

  test("the cursor row keeps its selection colour under the pointer", async () => {
    const { setup, log, frame, theme } = await mountApp();
    log.append(question);
    const { x, y } = at(await frame(), "1. Postgres");
    await setup.mockMouse.moveTo(x, y);
    expect(await bgOf(setup, "1. Postgres")).toBe(theme.sel);
  });

  test("panel flags, permission options and tabs highlight too", async () => {
    const { setup, log, frame, theme } = await mountApp({
      height: 50,
      events: [prompt("go"), flagged],
    });
    log.append(permission("tc1"));
    for (const text of ["Deletes files", "Deny"]) {
      const { x, y } = at(await frame(), text);
      await setup.mockMouse.moveTo(x + 1, y);
      expect({ text, bg: await bgOf(setup, text) }).toEqual({ text, bg: theme.hover });
    }
  });
});

describe("mouse: tab hover", () => {
  test("an inactive tab highlights under the pointer; the active one keeps its colour", async () => {
    const { setup, addTab, tabs, frame, theme } = await mountApp();
    addTab("t2", "s2");
    tabs.select("t2");
    const bgAt = async (text: string) => {
      await setup.renderOnce();
      const span = setup.captureSpans().lines[0]?.spans.find((s) => s.text === text);
      return hex(span?.bg);
    };
    const one = at(await frame(), " 1 ");
    await setup.mockMouse.moveTo(one.x + 1, one.y);
    expect(await bgAt("1")).toBe(theme.hover);
    const two = at(await frame(), " 2 ");
    await setup.mockMouse.moveTo(two.x + 1, two.y);
    expect(await bgAt("2")).toBe(theme.bg);
  });
});

describe("mouse: tabs and wheel", () => {
  test("clicking a tab switches to it", async () => {
    const { setup, tabs, addTab, frame } = await mountApp();
    addTab("t2", "s2");
    tabs.select("t2");
    const { x, y } = at(await frame(), " 1 ");
    await setup.mockMouse.click(x + 1, y);
    expect(tabs.active()?.id).toBe("t1");
  });

  test("the wheel scrolls the transcript", async () => {
    const filler = Array.from({ length: 60 }, (_, i) => prompt(`filler ${i}`));
    const { setup, frame } = await mountApp({
      height: 40,
      events: filler,
      // The earlier section would list the newest prompts too.
      layout: { panelWidth: 58, tickerWidth: 26, collapsed: ["earlier"] },
    });
    const f = await frame();
    expect(f).not.toContain("filler 30 ");
    const { x, y } = at(f, "filler 59");
    for (let i = 0; i < 20; i++) await setup.mockMouse.scroll(x, y, "up");
    expect(await frame()).not.toContain("filler 59");
  });
});
