import { describe, expect, test } from "bun:test";
import { SyntaxStyle } from "@opentui/core";
import { testRender, useRenderer } from "@opentui/solid";
import type { RigEventBody } from "../../../../src/state/events.ts";
import { handoffPrompt } from "../../../../src/state/handoff.ts";
import { initialTranscript, reduceTranscript } from "../../../../src/state/transcript.ts";
import { typingDots } from "../../../../src/ui/theme/motion.ts";
import { createTheme } from "../../../../src/ui/theme/theme.ts";
import { ThemeContext } from "../../../../src/ui/theme/theme-context.ts";
import { Transcript } from "../../../../src/ui/transcript/transcript.tsx";
import { isTyping } from "../../../../src/ui/transcript/typing.tsx";
import { stamp } from "../../../support/events.ts";

const S = "s";
const prompt = (text = "go"): RigEventBody => ({ type: "user_prompt", sessionId: S, text });
const says = (role: "agent" | "thought", text: string): RigEventBody => ({
  type: "message_chunk",
  sessionId: S,
  role,
  text,
});
const tool: RigEventBody = {
  type: "tool_call",
  sessionId: S,
  toolCallId: "t",
  title: "Read a.ts",
  status: "in_progress",
};
const transcript = (...bodies: RigEventBody[]) =>
  stamp(bodies).reduce(reduceTranscript, initialTranscript(S));

describe("typingDots", () => {
  const theme = createTheme("dark", "truecolor");
  const colors = (frame: number, motion = true) =>
    typingDots(theme, theme.claude, frame, motion).map((dot) => dot.fg);

  test("each dot lights up in turn", () => {
    const peak = (dot: number) =>
      Array.from({ length: 12 }, (_, i) => colors(i)[dot]).indexOf(theme.claude);
    expect(peak(0)).toBeGreaterThan(-1);
    expect(peak(1)).toBeGreaterThan(peak(0));
    expect(peak(2)).toBeGreaterThan(peak(1));
  });

  test("the loop has no jump, and a resting dot still shows", () => {
    expect(colors(12)).toEqual(colors(0));
    for (let frame = 0; frame < 12; frame++) expect(colors(frame)).not.toContain(theme.bg);
  });

  test("without motion every dot stays lit and still", () => {
    const lit = [theme.claude, theme.claude, theme.claude];
    expect(colors(0, false)).toEqual(lit);
    expect(colors(7, false)).toEqual(lit);
  });
});

describe("isTyping", () => {
  const working = { busy: true, waiting: false, liftedKey: undefined };

  const done: RigEventBody = {
    type: "tool_call_update",
    sessionId: S,
    toolCallId: "t",
    status: "completed",
  };

  test("from the prompt, and between steps", () => {
    expect(isTyping(transcript(prompt()), working)).toBe(true);
    expect(isTyping(transcript(prompt(), says("agent", "Looking."), tool, done), working)).toBe(
      true,
    );
  });

  test("not while a tool or a thought has its own spinner, even above a newer message", () => {
    expect(isTyping(transcript(prompt(), says("thought", "hm")), working)).toBe(false);
    expect(isTyping(transcript(prompt(), tool), working)).toBe(false);
    expect(isTyping(transcript(prompt(), tool, prompt("also this")), working)).toBe(false);
  });

  test("a tool an earlier turn left running doesn't hide them", () => {
    const end: RigEventBody = { type: "turn_end", sessionId: S, stopReason: "cancelled" };
    expect(isTyping(transcript(prompt(), tool, end, prompt("again")), working)).toBe(true);
  });

  test("not once the reply is arriving, nor while idle or waiting on you", () => {
    expect(isTyping(transcript(prompt(), says("agent", "Done")), working)).toBe(false);
    expect(isTyping(transcript(prompt()), { ...working, busy: false })).toBe(false);
    expect(isTyping(transcript(prompt()), { ...working, waiting: true })).toBe(false);
  });

  test("not in a hidden turn: nothing it writes shows in the chat", () => {
    expect(isTyping(transcript(prompt(handoffPrompt([]))), working)).toBe(false);
  });
});

test("only the dots show, on Claude's side, under the last row", async () => {
  const setup = await testRender(
    () => (
      <ThemeContext.Provider value={createTheme("dark", "truecolor")}>
        <Transcript
          transcript={transcript(prompt("fix it"))}
          syntax={SyntaxStyle.fromStyles({}, useRenderer().nativeScene)}
          streaming
          typing
          expanded={false}
          tick={0}
          now={0}
          openRows={new Set()}
        />
      </ThemeContext.Provider>
    ),
    { width: 80, height: 20 },
  );
  for (let i = 0; i < 4; i++) await setup.renderOnce();
  const lines = setup.captureCharFrame().split("\n");
  const row = (text: string) => lines.findIndex((l) => l.includes(text));
  expect(lines[row("● ● ●")]?.trimEnd()).toMatch(/^ {2}● ● ●( *█)?$/);
  expect(row("● ● ●")).toBeGreaterThan(row("fix it"));
  expect(row("CLAUDE")).toBe(-1);
  setup.renderer.destroy();
});
