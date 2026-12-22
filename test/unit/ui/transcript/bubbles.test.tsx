import { describe, expect, test } from "bun:test";
import { RGBA, SyntaxStyle } from "@opentui/core";
import { testRender, useRenderer } from "@opentui/solid";
import { createSignal } from "solid-js";
import {
  type ItemTimes,
  initialTranscript,
  type TranscriptItem,
} from "../../../../src/state/transcript.ts";
import { bubbleTime, clockLabel, spinnerFrame } from "../../../../src/text/format.ts";
import { createTheme } from "../../../../src/ui/theme/theme.ts";
import { ThemeContext } from "../../../../src/ui/theme/theme-context.ts";
import type { Activity } from "../../../../src/ui/transcript/liveness.ts";
import { TranscriptItems } from "../../../../src/ui/transcript/transcript.tsx";

const AT = new Date(2026, 10, 13, 9, 1).getTime();

function transcriptOf(items: TranscriptItem[], times: Record<string, ItemTimes> = {}) {
  return {
    ...initialTranscript("s"),
    items,
    index: Object.fromEntries(items.map((it, i) => [it.key, i])),
    times,
  };
}

/** Markdown lays out asynchronously: render until the frame stops changing. */
async function settle(setup: { renderOnce(): Promise<void>; captureCharFrame(): string }) {
  let last = "";
  for (let same = 0, i = 0; same < 6 && i < 60; i++) {
    await setup.renderOnce();
    await Bun.sleep(20);
    const frame = setup.captureCharFrame();
    same = frame === last ? same + 1 : 0;
    last = frame;
  }
}

/** The thread alone, `width` columns wide; returns its lines with trailing spaces cut. */
async function mount(
  items: TranscriptItem[],
  opts: {
    width?: number;
    times?: Record<string, ItemTimes>;
    liftedKey?: string;
    streaming?: boolean;
    activity?: Activity & { frame: number; motion: boolean };
  } = {},
) {
  const setup = await testRender(
    () => (
      <ThemeContext.Provider value={createTheme("dark", "truecolor")}>
        <TranscriptItems
          transcript={transcriptOf(items, opts.times)}
          syntax={SyntaxStyle.fromStyles({}, useRenderer().nativeScene)}
          streaming={opts.streaming ?? false}
          expanded={false}
          tick={opts.activity?.frame ?? 0}
          now={0}
          openRows={new Set()}
          liftedKey={opts.liftedKey}
          activity={opts.activity}
        />
      </ThemeContext.Provider>
    ),
    { width: opts.width ?? 100, height: 40 },
  );
  await settle(setup);
  return setup;
}

async function draw(...args: Parameters<typeof mount>) {
  return (await mount(...args))
    .captureCharFrame()
    .split("\n")
    .map((l) => l.trimEnd());
}

const you = (text: string, key = "u1"): TranscriptItem => ({ kind: "user", key, text });
const claude = (text: string, key = "a1"): TranscriptItem => ({ kind: "agent", key, text });
const tool = (key: string): TranscriptItem => ({
  kind: "tool",
  key,
  toolCallId: key,
  title: "Read a.ts",
  status: "completed",
  content: [],
});
/** The rows between a bubble's top and bottom outline, outline included. */
function bubble(lines: string[], marker: string): string[] {
  const at = lines.findIndex((l) => l.includes(marker));
  let top = at;
  while (top > 0 && !lines[top]?.includes("╭")) top--;
  let bottom = at;
  while (bottom < lines.length - 1 && !lines[bottom]?.includes("╰")) bottom++;
  return lines.slice(top, bottom + 1);
}

/** The row under a bubble's outline. */
function under(lines: string[], marker: string): string {
  const at = lines.findIndex((l) => l.includes(marker));
  return lines[lines.findIndex((l, i) => i > at && l.includes("╰")) + 1] ?? "";
}

describe("chat bubbles", () => {
  test("your message sits right, outlined, with a YOU chip on the band and the time under it", async () => {
    const lines = await draw([you("cool, delete the APP-110 branch")], {
      times: { u1: { startedAt: AT } },
    });
    const b = bubble(lines, "cool, delete");
    expect(b[0]).toContain("╭");
    const band = b[1] ?? "";
    expect(band).toMatch(/│ +YOU +│$/);
    expect(under(lines, "cool, delete")).toMatch(new RegExp(`^ +.*${clockLabel(AT)}$`));
    expect(band.length).toBeGreaterThanOrEqual(98);
    expect(band.trimEnd().endsWith("│")).toBe(true);
    const text = lines.find((l) => l.includes("cool, delete")) ?? "";
    expect(text.indexOf("cool")).toBeGreaterThan(30);
  });

  test("a sent message has one tick and its time under it; a read one has two, and when it was read", async () => {
    const at = { startedAt: AT, sent: true };
    const receipt = async (time: object) =>
      under(await draw([you("ok")], { times: { u1: { ...at, ...time } } }), "ok").trim();
    const day = "Fri 13 Nov · ";
    expect(await receipt({})).toBe(`✓ ${day}${clockLabel(AT)}`);
    const readAt = AT + 120_000;
    expect(await receipt({ readAt })).toBe(`✓✓ read ${day}${clockLabel(readAt)}`);
  });

  test("a later message's receipt has no date, and a replayed one has no ticks", async () => {
    const lines = await draw([you("first"), you("second", "u2")], {
      times: { u1: { startedAt: AT }, u2: { startedAt: AT, readAt: AT, sent: true } },
    });
    expect(under(lines, "first")).not.toContain("✓");
    expect(under(lines, "second").trim()).toBe(`✓✓ read ${clockLabel(AT)}`);
  });

  test("a reaction sits on the bottom edge, at the left, and the outline stays straight", async () => {
    const lines = await draw([{ ...you("skip the docs"), reaction: "👍" } as TranscriptItem]);
    const b = bubble(lines, "skip the docs");
    expect(b.at(-1)).toMatch(/^ *╰─+ 👍 ─+╯$/);
    expect(Bun.stringWidth(b.at(-1) ?? "")).toBe(Bun.stringWidth(b[0] ?? ""));
    expect(b).toHaveLength(4);
  });

  test("a message that is only a reaction draws nothing, and its line never shows", async () => {
    const lines = await draw([
      you("go"),
      claude("Reaction: 👍"),
      claude("Reaction: 👀\nOn it.", "a2"),
    ]);
    expect(lines.join("\n")).not.toContain("Reaction");
    expect(lines.filter((l) => l.includes("CLAUDE"))).toHaveLength(1);
    expect(lines.join("\n")).toContain("On it.");
  });

  test("claude's band shows the time once the message is done", async () => {
    const at = new Date(2026, 10, 14, 14, 3).getTime();
    const lines = await draw([claude("all done")], { times: { a1: { startedAt: at } } });
    expect(bubble(lines, "all done")[1]).toContain("CLAUDE   Sat 14 Nov · 14:03");
  });

  test("the first bubble of a day carries the date, the next only the time", async () => {
    const at = new Date(2026, 10, 14, 14, 2).getTime();
    const lines = await draw([you("one"), claude("two")], {
      times: { u1: { startedAt: at }, a1: { startedAt: at + 60_000 } },
    });
    expect(under(lines, "one").trim()).toBe("Sat 14 Nov · 14:02");
    const second = bubble(lines, "two")[1] ?? "";
    expect(second).toContain("CLAUDE   14:03");
    expect(second).not.toContain("Nov");
  });

  test("the body sits two columns inside the outline", async () => {
    const lines = await draw([claude("hello there")]);
    expect(lines.some((l) => l.startsWith("  │  hello there"))).toBe(true);
  });

  test("a bubble is a full rounded outline whose first row is the top edge and second the band", async () => {
    const setup = await mount([claude("hello there")], { times: { a1: { startedAt: AT } } });
    const lines = setup.captureCharFrame().split("\n");
    const top = lines.findIndex((l) => l.includes("╭"));
    expect(lines[top]?.trim()).toMatch(/^╭─+╮$/);
    expect(lines[top + 1]).toContain("CLAUDE");
    expect(lines[top + 1]).toContain(bubbleTime(AT, undefined));
    expect(lines[top + 1]?.trim().startsWith("│")).toBe(true);
    expect(lines.join("\n")).not.toContain("▄");
    const theme = createTheme("dark", "truecolor");
    const spans = setup.captureSpans().lines[top + 1]?.spans ?? [];
    const run = spans.find((sp) => sp.text.includes(bubbleTime(AT, undefined)));
    expect(run?.bg.equals(RGBA.fromHex(theme.claudeBand))).toBe(true);
  });

  test("with no stamped time the band shows only the name", async () => {
    const band = bubble(await draw([you("hello")]), "hello")[1] ?? "";
    expect(band).toMatch(/│\s+YOU\s+│$/);
  });

  test("claude's prose sits left with claude on the band", async () => {
    const lines = await draw([claude("I deleted the branch.")], {
      times: { a1: { startedAt: AT } },
    });
    expect(lines.some((l) => l.startsWith(`  │  CLAUDE   ${bubbleTime(AT, undefined)}`))).toBe(
      true,
    );
    expect(lines.some((l) => l.startsWith("  │  I deleted the branch."))).toBe(true);
  });

  test("your long message wraps at 70%", async () => {
    const lines = await draw([you("word ".repeat(60).trim())]);
    for (const l of bubble(lines, "word")) {
      expect(l.search(/[╭│╰]/)).toBeGreaterThanOrEqual(28);
      expect(l.length).toBeLessThanOrEqual(100);
    }
  });

  test("claude's bubble stops at 85%", async () => {
    const lines = await draw([claude("word ".repeat(60).trim())]);
    for (const l of bubble(lines, "word")) expect(l.length).toBeLessThanOrEqual(87);
  });

  test("a long unbroken URL wraps inside the outline", async () => {
    const url = `https://example.com/${"a".repeat(200)}`;
    const lines = await draw([claude(`see ${url}`)]);
    const b = bubble(lines, "see");
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(100);
    for (const l of b.slice(1, -1)) {
      expect(l.trimStart().startsWith("│")).toBe(true);
      expect(l.endsWith("│")).toBe(true);
    }
  });

  test("narrow pane: bubbles use the full width", async () => {
    const lines = await draw([you("word ".repeat(30).trim())], { width: 50 });
    const b = bubble(lines, "word");
    expect(b[0]?.indexOf("╭")).toBe(2);
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(50);
  });

  test("code block and table stay inside the outline", async () => {
    const md = "Here:\n\n```ts\nconst a = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |";
    const b = bubble(await draw([claude(md)]), "Here:");
    expect(b.some((l) => l.includes("const a = 1;"))).toBe(true);
    for (const l of b.slice(1, -1)) {
      expect(l.startsWith("  │")).toBe(true);
      expect(l.endsWith("│")).toBe(true);
    }
  });

  test("a wrapped bullet hangs under its text, not under its marker", async () => {
    const item = "word ".repeat(30).trim();
    const lines = await draw([claude(`Steps:\n\n- ${item}\n- short`)], { width: 50 });
    const first = lines.findIndex((l) => l.includes("- word"));
    const col = lines[first]?.indexOf("- word") ?? -1;
    expect(col).toBeGreaterThan(0);
    const next = lines[first + 1] ?? "";
    expect(next.slice(0, col + 2).trim()).toBe("│");
    expect(next.slice(col, col + 2)).toBe("  ");
    expect(next.slice(col + 2, col + 6)).toBe("word");
  });

  test("a table inside a bubble still draws box borders", async () => {
    const lines = await draw([claude("|name|v|\n|---|---|\n|alpha|1|")]);
    const row = lines.find((l) => l.includes("alpha")) ?? "";
    expect(row.split("│").length).toBeGreaterThanOrEqual(4);
    expect(lines.some((l) => /┌.*┬.*┐/.test(l))).toBe(true);
  });

  test("streaming prose never shrinks the bubble", async () => {
    const [text, setText] = createSignal("a".repeat(40));
    const [streaming, setStreaming] = createSignal(true);
    const setup = await testRender(
      () => (
        <ThemeContext.Provider value={createTheme("dark", "truecolor")}>
          <TranscriptItems
            transcript={transcriptOf([claude(text())])}
            syntax={SyntaxStyle.fromStyles({}, useRenderer().nativeScene)}
            streaming={streaming()}
            expanded={false}
            tick={0}
            now={0}
            openRows={new Set()}
          />
        </ThemeContext.Provider>
      ),
      { width: 100, height: 12 },
    );
    const right = async () => {
      await settle(setup);
      const top =
        setup
          .captureCharFrame()
          .split("\n")
          .find((l) => l.includes("╭")) ?? "";
      return top.trimEnd().length;
    };
    const wide = await right();
    setText("b".repeat(10));
    expect(await right()).toBe(wide);
    setStreaming(false);
    expect(await right()).toBeLessThan(wide);
  });

  test("a queued message shows the queued note under its text", async () => {
    const b = bubble(
      await draw([{ kind: "user", key: "u1", text: "fix it", queued: true }]),
      "fix it",
    );
    expect(b[1]).toContain(" YOU ");
    expect(b.join("\n")).toContain("queued");
    const at = b.findIndex((l) => l.includes("fix it"));
    expect(b[at + 1]).toContain("queued · sends when the session starts");
  });

  test("a streaming message shows the activity in place of the time", async () => {
    const activity = { verb: "pondering", elapsedMs: 3000, frame: 2, motion: false };
    const b = bubble(
      await draw([claude("working on it")], {
        streaming: true,
        activity,
        times: { a1: { startedAt: AT } },
      }),
      "working",
    );
    const band = b[1] ?? "";
    expect(band).toContain(" CLAUDE ");
    expect(band).toContain(spinnerFrame(2));
    expect(band).toContain("pondering");
    expect(band).not.toContain(clockLabel(AT));
    expect(band.trimEnd().endsWith("│")).toBe(true);
  });

  test("the band's status never overflows a short bubble", async () => {
    const activity = { verb: "untangling", elapsedMs: 3000, frame: 0, motion: false };
    const b = bubble(await draw([claude("ok")], { streaming: true, activity }), "ok");
    expect(b[1]).toContain("untangling");
    expect(b[1]).toContain("3s");
  });

  test("a message lifted entirely into the tray draws no bubble", async () => {
    const text = "Your move:\n1. Run `rig`";
    const lines = await draw([claude(text)], { liftedKey: "a1" });
    expect(lines.some((l) => l.includes("CLAUDE"))).toBe(false);
  });

  test("a hidden row between a bubble and the next row still leaves one blank row", async () => {
    const lines = await draw([
      claude("ok"),
      {
        kind: "tool",
        key: "tool:q1",
        toolCallId: "q1",
        title: "Ask",
        status: "pending",
        content: [],
      },
      { kind: "question", key: "question:q1", toolCallId: "q1", message: "Rename?", questions: [] },
    ]);
    const at = lines.findIndex((l) => l.includes("Rename?"));
    expect(lines[at - 1]).toBe("");
    expect(lines[at - 2]).toContain("╰");
  });

  test("a compact table gets the room it needs", async () => {
    const lines = await draw([claude("|name|v|\n|---|---|\n|alpha|1|")]);
    expect(lines.some((l) => l.includes("alpha"))).toBe(true);
  });

  test("tabs count toward the bubble width", async () => {
    const go = "```go\nfunc f() {\n\t\t\treturn somethingLongerHere\n}\n```";
    const lines = await draw([claude(go)]);
    expect(lines.some((l) => l.includes("return somethingLongerHere"))).toBe(true);
  });

  test("one blank row before and after a bubble", async () => {
    const lines = await draw([you("go"), tool("t1"), claude("done it"), tool("t2")]);
    const tops = lines.flatMap((l, i) => (l.includes("╭") ? [i] : []));
    for (const top of tops.slice(1)) expect(lines[top - 1]).toBe("");
    const end = lines.findLastIndex((l) => l.includes("╰"));
    expect(lines[end + 1]).toBe("");
    expect(lines[end + 2]).toContain("Read a.ts");
    const t1 = lines.findIndex((l) => l.includes("Read a.ts"));
    expect(lines[t1 - 1]).toBe("");
  });

  test("a message the tray lifted entirely adds no blank rows of its own", async () => {
    const lines = await draw(
      [
        tool("t1"),
        claude("Your move:\n1. Run `rig`"),
        { kind: "turn_end", key: "end", stopReason: "end_turn" },
      ],
      { liftedKey: "a1" },
    );
    const a = lines.findIndex((l) => l.includes("Read a.ts"));
    const b = lines.findIndex((l) => l.includes("done"));
    expect(lines.slice(a + 1, b)).toEqual([""]);
  });

  test("a thought and a tool run together", async () => {
    const lines = await draw([{ kind: "thought", key: "th1", text: "hmm" }, tool("t1")]);
    const a = lines.findIndex((l) => l.includes("thought"));
    expect(lines[a + 1]).toContain("Read a.ts");
  });

  test("a notice has a blank row on each side", async () => {
    const lines = await draw([
      tool("t1"),
      { kind: "notice", key: "n1", message: "heads up" },
      tool("t2"),
    ]);
    const n = lines.findIndex((l) => l.includes("heads up"));
    expect(lines[n - 1]).toBe("");
    expect(lines[n - 2]).toContain("Read a.ts");
    expect(lines[n + 1]).toBe("");
    expect(lines[n + 2]).toContain("Read a.ts");
  });
});

describe("the done row's time", () => {
  const END_AT = new Date(2026, 10, 14, 14, 9).getTime();
  const turn = (middle: TranscriptItem[]): TranscriptItem[] => [
    you("go"),
    ...middle,
    { kind: "turn_end", key: "end", stopReason: "end_turn" },
  ];
  const times = { u1: { startedAt: AT }, a1: { startedAt: AT }, end: { startedAt: END_AT } };
  const doneRow = (lines: string[]) => lines.find((l) => l.includes("✓ done")) ?? "";

  test("a turn with a Claude bubble leaves the clock to the bubble's band", async () => {
    const row = doneRow(await draw(turn([claude("all done")]), { times }));
    expect(row).toContain("✓ done");
    expect(row).not.toContain(clockLabel(END_AT));
  });

  test("a tool-only turn keeps the clock", async () => {
    const row = doneRow(await draw(turn([tool("t1")]), { times }));
    expect(row).toContain(clockLabel(END_AT));
  });

  test("a turn whose prose went to the tray keeps the clock", async () => {
    const row = doneRow(
      await draw(turn([claude("Your move:\n1. Run `rig`")]), { times, liftedKey: "a1" }),
    );
    expect(row).toContain(clockLabel(END_AT));
  });
});
