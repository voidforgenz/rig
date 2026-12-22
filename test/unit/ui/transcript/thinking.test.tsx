import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { initialTranscript, type TranscriptItem } from "../../../../src/state/transcript.ts";
import { Ticker } from "../../../../src/ui/input/ticker.tsx";
import { createTheme } from "../../../../src/ui/theme/theme.ts";
import { ThemeContext } from "../../../../src/ui/theme/theme-context.ts";
import {
  liveThought,
  THINKING_ROWS,
  Thinking,
  tailLines,
} from "../../../../src/ui/transcript/thinking.tsx";

const theme = createTheme("dark", "truecolor");
const SID = "m";
const user = (key: string): TranscriptItem => ({ kind: "user", key, text: "go" });
const thought = (key: string, text: string): TranscriptItem => ({ kind: "thought", key, text });
const agent = (key: string): TranscriptItem => ({ kind: "agent", key, text: "reply" });
const transcript = (items: TranscriptItem[], open: string[] = []) => ({
  ...initialTranscript(SID),
  items,
  times: Object.fromEntries(
    items.map((i) => [
      i.key,
      open.includes(i.key) ? { startedAt: 1 } : { startedAt: 1, endedAt: 2 },
    ]),
  ),
});

describe("liveThought", () => {
  test("nothing when the turn is not running", () => {
    expect(liveThought(transcript([user("u"), thought("t", "hm")]), false)).toBeUndefined();
  });
  test("nothing when this turn has no thought, or only a blank one", () => {
    expect(liveThought(transcript([thought("old", "earlier"), user("u")]), true)).toBeUndefined();
    expect(liveThought(transcript([user("u"), thought("t", "  \n")]), true)).toBeUndefined();
  });
  test("the newest thought since the last prompt, live while its span is open", () => {
    const tr = transcript(
      [user("u"), thought("t1", "first"), agent("a"), thought("t2", "second")],
      ["t2"],
    );
    expect(liveThought(tr, true)).toEqual({ key: "t2", text: "second", live: true });
    const closed = transcript([user("u"), thought("t1", "first"), agent("a")]);
    expect(liveThought(closed, true)).toEqual({ key: "t1", text: "first", live: false });
  });
});

describe("tailLines", () => {
  test("wraps by word and keeps the last rows", () => {
    expect(tailLines("one two three four five six", 9, 2)).toEqual(
      ["three", "four five", "six"].slice(-2),
    );
    expect(tailLines("one two three", 9, 6)).toEqual(["one two", "three"]);
  });
  test("paragraph breaks start a new line; blank lines are dropped", () => {
    expect(tailLines("a b\n\nc", 10, 6)).toEqual(["a b", "c"]);
  });
  test("a word wider than the column is cut to fit, wide characters whole", () => {
    const lines = tailLines("x".repeat(25), 10, 6);
    expect(lines).toEqual(["x".repeat(10), "x".repeat(10), "x".repeat(5)]);
    for (const line of tailLines("漢".repeat(12), 9, 6)) {
      expect(Bun.stringWidth(line)).toBeLessThanOrEqual(9);
    }
  });
  test("no room gives nothing", () => {
    expect(tailLines("abc", 0, 6)).toEqual([]);
  });
});

describe("thinking in the ticker column", () => {
  async function frame(thinking: boolean) {
    const text = Array.from({ length: 12 }, (_, i) => `step${i}`).join(" ");
    const setup = await testRender(
      () => (
        <ThemeContext.Provider value={theme}>
          <Ticker
            width={26}
            transcript={transcript([user("u")])}
            tick={0}
            height={30}
            motion={false}
            {...(thinking ? { thinking: <Thinking text={text} live width={24} tick={0} /> } : {})}
          />
        </ThemeContext.Provider>
      ),
      { width: 26, height: 30 },
    );
    await setup.renderOnce();
    return setup.captureCharFrame().split("\n");
  }

  test("a heading and the last rows of the thought, at the bottom of the column", async () => {
    const rows = await frame(true);
    const at = rows.findIndex((l) => l.includes("thinking"));
    expect(at).toBeGreaterThan(0);
    const body = rows.slice(at + 1).filter((l) => l.trim() !== "");
    expect(body.length).toBeGreaterThan(0);
    expect(body.length).toBeLessThanOrEqual(THINKING_ROWS);
    expect(body.at(-1)).toContain("step11");
    expect(rows.join("\n")).not.toContain("INSERT PROMPT");
  });

  test("without a thought the idle state shows", async () => {
    expect((await frame(false)).join("\n")).toContain("INSERT PROMPT");
  });
});
