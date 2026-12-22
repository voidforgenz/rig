import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { TICKER_DEFAULT_WIDTH } from "../../../../src/persist/layout.ts";
import type { RigEventBody } from "../../../../src/state/events.ts";
import { stepDots } from "../../../../src/text/format.ts";
import { GUTTER, TEXT } from "../../../../src/ui/theme/spacing.ts";
import { createTheme } from "../../../../src/ui/theme/theme.ts";
import { ThemeContext } from "../../../../src/ui/theme/theme-context.ts";
import { stepLayout, YourMoveTray } from "../../../../src/ui/transcript/tray.tsx";
import { mountApp, permission, SID, testImage } from "../../../support/ui.tsx";

const reply =
  'Pushed.\n\nYour move:\n1. Run `rig` in a new pane\n2. Visual check 1: observer band shows "ready"\n3. /quit; tell me if a server stays up';
const prompt = (sessionId = SID): RigEventBody => ({ type: "user_prompt", sessionId, text: "go" });
const agent = (text: string, sessionId = SID): RigEventBody => ({
  type: "message_chunk",
  sessionId,
  role: "agent",
  messageId: "a1",
  text,
});
const end = (stopReason = "end_turn", sessionId = SID): RigEventBody => ({
  type: "turn_end",
  sessionId,
  stopReason,
});
const finished = [prompt(), agent(reply), end()];
/** Image loads resolve off the render loop. */
const settle = () => Bun.sleep(5);
const four =
  "Done.\n\nYour move:\n1. Run `rig` here\n2. Open the panel\n3. Resize it\n4. Quit the app";

function hex(rgba: { buffer: ArrayLike<number> } | undefined): string | undefined {
  const b = rgba?.buffer;
  if (!b) return undefined;
  return `#${[b[0], b[1], b[2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`;
}

/** The tray band; the input hint "ctrl+y your move" does not match. */
const BAND = /›\s+your move/;
const STRIP_KEYS = "←→ pick · enter view · x remove · esc back";

/** The app with the clipboard stubbed, as copy.test.tsx does. */
async function mounted(opts: Parameters<typeof mountApp>[0] = {}) {
  const app = await mountApp(opts);
  const copied: string[] = [];
  app.setup.renderer.copyToClipboardOSC52 = (text: string) => {
    copied.push(text);
    return true;
  };
  return { ...app, copied };
}

describe("tray above the input", () => {
  test("exactly one blank row between the tray and the input block", async () => {
    const { frameWhere } = await mounted({ events: finished, width: 80 });
    const lines = (await frameWhere((f) => BAND.test(f))).split("\n");
    const lastStep = lines.findLastIndex((l) => new RegExp(`^ {${GUTTER}}3 `).test(l));
    const input = lines.findIndex((l) => l.includes("Ask Claude"));
    // tray's last row, one blank row, the strip's padding row, the block's padding row, the prompt
    expect(input).toBe(lastStep + 4);
  });
});

describe("wide tray list form", () => {
  test("a long step wraps under its text, not under its number", async () => {
    const theme = createTheme("dark", "truecolor");
    const setup = await testRender(
      () => (
        <ThemeContext.Provider value={theme}>
          <box width={50} flexDirection="column">
            <YourMoveTray
              steps={["Run the migration and then check every table for drift against prod"]}
              cursor={0}
              focused={false}
              width={50}
              onFocus={() => {}}
              onPick={() => {}}
            />
          </box>
        </ThemeContext.Provider>
      ),
      { width: 50, height: 10 },
    );
    await setup.renderOnce();
    const lines = setup.captureCharFrame().split("\n");
    const first = lines.findIndex((l) => /^ {2}1 Run/.test(l));
    expect(first).toBeGreaterThan(-1);
    expect(lines[first]?.indexOf("Run")).toBe(TEXT);
    expect(lines[first + 1]?.search(/\S/)).toBe(TEXT);
  });
});

describe("step layout", () => {
  test("cards from 90 content columns for 2 to 4 steps, else a list", () => {
    const steps = (n: number) => Array.from({ length: n }, (_, i) => `step ${i}`);
    expect(stepLayout(90, steps(3))).toBe("cards");
    expect(stepLayout(89, steps(3))).toBe("list");
    expect(stepLayout(120, steps(1))).toBe("list");
    expect(stepLayout(120, steps(5))).toBe("list");
  });

  test("a list when any step needs more than two card lines", () => {
    // 153 content columns, 3 cards of 49, 45 cells of text a line
    expect(stepLayout(153, ["a", "b", "x".repeat(90)])).toBe("cards");
    expect(stepLayout(153, ["a", "b", "x".repeat(91)])).toBe("list");
    expect(stepLayout(153, ["a", "b", `${"word ".repeat(30)}end`])).toBe("list");
  });

  test("dots mark the cursor and join up to it", () => {
    expect(stepDots(0, 3)).toBe("●━━○──○");
    expect(stepDots(1, 3)).toBe("○━━●──○");
  });
});

describe("YOUR MOVE tray", () => {
  test("wide: the steps sit on one row as cards, under a band with dots", async () => {
    const { frameWhere } = await mounted({ events: finished, width: 109 });
    const lines = (await frameWhere((f) => BAND.test(f))).split("\n");
    const band = lines.findIndex((l) => BAND.test(l));
    expect(lines[band]).toContain("1 of 3");
    expect(lines[band]).toContain("●━━○──○");
    const row = lines[band + 1] as string;
    expect(row).toMatch(/1 .*2 .*3 /);
    expect(row).toContain("Run rig");
  });

  test("at exactly 90 content columns four cards fit, the last ending before the right padding", async () => {
    const content = 90;
    const width = content + 2 * GUTTER;
    const card = Math.floor((content + 2) / 4) - 2;
    const { frameWhere } = await mounted({
      events: [prompt(), agent(four), end()],
      width,
    });
    const lines = (await frameWhere((f) => BAND.test(f))).split("\n");
    const row = lines[lines.findIndex((l) => BAND.test(l)) + 1] as string;
    expect(row).toMatch(/1 .*2 .*3 .*4 /);
    expect(row[GUTTER + 3 * (card + 2)]).toBe("4");
    expect(row.slice(width - GUTTER, width).trim()).toBe("");
  });

  test("the lit list row fills the content width: GUTTER cells in, GUTTER cells short of the edge", async () => {
    const { setup, frameWhere, theme } = await mounted({ events: finished, width: 80 });
    const lines = (await frameWhere((f) => BAND.test(f))).split("\n");
    const y = lines.findIndex((l) => BAND.test(l)) + 1;
    const cells = setup
      .captureSpans()
      .lines[y]?.spans.flatMap((s) => [...s.text].map(() => hex(s.bg)));
    expect(cells?.[GUTTER - 1]).not.toBe(theme.sel);
    expect(cells?.[GUTTER]).toBe(theme.sel);
    expect(cells?.[80 - GUTTER - 1]).toBe(theme.sel);
    expect(cells?.[80 - GUTTER]).not.toBe(theme.sel);
  });

  test("the lit card is on sel when focused, and offers to copy its one-line command", async () => {
    const { setup, frameWhere, theme } = await mounted({
      events: finished,
      width: 109,
    });
    const lines = (await frameWhere((f) => BAND.test(f))).split("\n");
    const band = lines.findIndex((l) => BAND.test(l));
    expect(lines[band + 2]).toContain("⏎ copy the command");
    const spans = setup.captureSpans().lines.flatMap((l) => l.spans);
    expect(hex(spans.find((s) => s.text.includes("Run rig"))?.bg)).toBe(theme.sel);
    expect(hex(spans.find((s) => s.text.includes("Visual check"))?.bg)).toBe(theme.raised);
  });

  test("unfocused, the lit card does not offer to copy", async () => {
    const { setup, frameWhere, frame } = await mounted({
      events: finished,
      width: 109,
    });
    await frameWhere((f) => f.includes("⏎ copy the command"));
    setup.mockInput.pressTab();
    const f = await frame();
    expect(f).toContain("tab to focus");
    expect(f).not.toContain("copy the command");
  });

  test("wide, a step too long for two card lines turns the tray into a list showing it whole", async () => {
    const long = `Check ${"the observer band and the panel ".repeat(4)}then tell me what you see there`;
    expect(long.length).toBeGreaterThanOrEqual(150);
    const text = `Done.\n\nYour move:\n1. Run \`rig\` here\n2. ${long}\n3. Quit the app`;
    const { frameWhere } = await mounted({
      events: [prompt(), agent(text), end()],
      width: 109,
    });
    const lines = (await frameWhere((f) => BAND.test(f))).split("\n");
    const band = lines.findIndex((l) => BAND.test(l));
    expect(lines[band + 1]).toContain("1 Run rig here");
    const body = lines
      .slice(band + 2, band + 6)
      .map((l) => (l.split("│")[0] ?? "").trim())
      .join(" ");
    expect(body.replace(/\s+/g, " ")).toContain(`2 ${long}`.replace(/\s+/g, " "));
  });

  test("narrow: each step is its own row", async () => {
    const { frameWhere } = await mounted({ events: finished, width: 80 });
    const lines = (await frameWhere((f) => BAND.test(f))).split("\n");
    const band = lines.findIndex((l) => BAND.test(l));
    expect(lines[band]).toContain("1 of 3");
    expect(lines[band + 1]).toContain("1 Run rig in a new pane");
    expect(lines[band + 2]).toContain("2 Visual check 1");
    expect(lines[band + 3]).toContain("3 /quit");
  });

  test("a finished reply's block moves into the tray", async () => {
    const { frameWhere } = await mounted({ events: finished });
    const f = await frameWhere((f) => f.includes("Pushed.") && BAND.test(f));
    expect(f).toContain("1 of 3");
    expect(f).toContain("1 Run rig in a new pane");
    expect(f).toContain('2 Visual check 1: observer band shows "ready"');
    expect(f).toContain("3 /quit; tell me if a server stays up");
    expect(f).toContain("⏎ copy");
    expect(f).toContain("Pushed.");
    expect(f).not.toContain("Your move:");
  });

  test("the tray sits above the input", async () => {
    const { frameWhere } = await mounted({ events: finished });
    const lines = (await frameWhere((f) => BAND.test(f))).split("\n");
    const tray = lines.findIndex((l) => BAND.test(l));
    const input = lines.findIndex((l) => l.includes("Ask Claude"));
    expect(tray).toBeGreaterThan(-1);
    expect(input).toBeGreaterThan(tray);
  });

  test("no block, no tray", async () => {
    const { frameWhere } = await mounted({ events: [prompt(), agent("Plain reply."), end()] });
    expect(BAND.test(await frameWhere((f) => f.includes("Plain reply.")))).toBe(false);
  });

  test("while streaming the block is hidden and no tray shows", async () => {
    const { frameWhere } = await mounted({ events: [prompt(), agent(reply)] });
    const f = await frameWhere((f) => f.includes("Pushed."));
    expect(f).toContain("Pushed.");
    expect(f).not.toContain("Your move:");
    expect(f).not.toContain("in a new pane");
    expect(BAND.test(f)).toBe(false);
  });

  test("prose after the list leaves the message whole and no tray", async () => {
    const { frameWhere } = await mounted({
      events: [prompt(), agent(`${reply}\n\nThanks!`), end()],
    });
    const f = await frameWhere((f) => f.includes("Thanks!"));
    expect(f).toContain("Your move:");
    expect(BAND.test(f)).toBe(false);
  });

  test("tab goes to a request first, then the tray, then the input", async () => {
    const { setup, log, frame } = await mounted({ events: finished });
    log.append(permission());
    let f = await frame();
    expect(f).toContain("esc back");
    expect(f).toContain("tab to focus");

    setup.mockInput.pressTab();
    f = await frame();
    expect(f).toContain("esc hide");
    expect(f).toContain("tab to answer");

    setup.mockInput.pressTab();
    f = await frame();
    expect(f).toContain("tab to focus");
    expect(f).toContain("tab to answer");

    setup.mockInput.pressTab();
    expect(await frame()).toContain("esc back");
  });

  test("with a request open, the tray docks below the window and above the input", async () => {
    const { log, frame } = await mounted({ events: finished });
    log.append(permission());
    const lines = (await frame()).split("\n");
    const window = lines.findIndex((l) => l.includes("permission · Bash"));
    const tray = lines.findIndex((l) => BAND.test(l));
    const input = lines.findIndex((l) => l.includes("Ask Claude"));
    expect(window).toBeGreaterThan(-1);
    expect(tray).toBeGreaterThan(window);
    expect(input).toBeGreaterThan(tray);
  });

  test("with images attached, tab reaches the strip after the tray, even mid-draft", async () => {
    const { setup, frame, calls } = await mounted({ events: finished });
    await setup.mockInput.pasteBracketedText("/tmp/one.png");
    await settle();
    await setup.mockInput.typeText("hi");
    setup.mockInput.pressTab();
    expect(await frame()).toContain("esc hide");
    setup.mockInput.pressTab();
    expect(await frame()).toContain(STRIP_KEYS);
    setup.mockInput.pressTab();
    const f = await frame();
    expect(f).not.toContain(STRIP_KEYS);
    expect(f).not.toContain("esc hide");
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual(["hi"]);
    expect(calls.promptImages[0]?.length).toBe(1);
  });

  test("↓ moves the lit step; enter copies its first command", async () => {
    const { setup, frame, copied } = await mounted({ events: finished });
    expect(await frame()).toContain("esc hide");
    setup.mockInput.pressArrow("down");
    expect(await frame()).toContain("2 of 3");
    setup.mockInput.pressArrow("up");
    expect(await frame()).toContain("1 of 3");
    setup.mockInput.pressEnter();
    expect(copied).toEqual(["rig"]);
  });

  test("enter on a step without a command copies nothing", async () => {
    const { setup, frame, copied } = await mounted({ events: finished });
    setup.mockInput.pressArrow("down");
    const f = await frame();
    expect(f).toContain("2 of 3");
    expect(f).not.toContain("⏎ copy");
    setup.mockInput.pressEnter();
    expect(copied).toEqual([]);
  });

  test("esc hides it and returns to the input; ctrl+y brings it back", async () => {
    const { setup, frame, calls, pressEsc } = await mounted({ events: finished });
    expect(await frame()).toContain("esc hide");
    pressEsc();
    expect(BAND.test(await frame())).toBe(false);
    expect(calls.cancels).toBe(0);

    setup.mockInput.pressKey("y", { ctrl: true });
    expect(await frame()).toContain("1 of 3");
    expect(await frame()).not.toContain("ctrl+y your move");

    pressEsc();
    await setup.mockInput.typeText("ok");
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual(["ok"]);
  });

  test("a typed letter while the tray has focus lands in the input", async () => {
    const { setup, frame, calls } = await mounted({ events: finished });
    expect(await frame()).toContain("esc hide");
    await setup.mockInput.typeText("hi");
    expect(await frame()).toContain("tab to focus");
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual(["hi"]);
  });

  test("while hidden, the input's hint offers ctrl+y", async () => {
    const { frame, pressEsc } = await mounted({ events: finished });
    expect(await frame()).not.toContain("ctrl+y your move");
    pressEsc();
    expect(await frame()).toContain("ctrl+y your move");
  });

  test("an emoji typed while the tray has focus lands in the input", async () => {
    const { setup, frame, calls } = await mounted({ events: finished });
    expect(await frame()).toContain("esc hide");
    // typeText splits by UTF-16 unit; a terminal sends the whole character, as pressKey does.
    setup.mockInput.pressKey("👍");
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual(["👍"]);
  });

  test("a paste while the tray has focus lands in the input", async () => {
    const { setup, frame, calls } = await mounted({ events: finished });
    expect(await frame()).toContain("esc hide");
    await setup.mockInput.pasteBracketedText("pasted text");
    expect(await frame()).toContain("tab to focus");
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual(["pasted text"]);
  });

  test("a pasted image path while the tray has focus attaches it", async () => {
    const { setup, frame, calls } = await mounted({ events: finished });
    expect(await frame()).toContain("esc hide");
    await setup.mockInput.pasteBracketedText("/tmp/one.png");
    await settle();
    expect(calls.attached).toEqual([["/tmp/one.png"]]);
    setup.mockInput.pressEnter();
    expect(calls.promptImages[0]?.length).toBe(1);
  });

  test("ctrl+v while the tray has focus attaches the clipboard image to the input", async () => {
    const { setup, frame, calls } = await mounted({
      events: finished,
      clipboard: testImage("/clip/Pasted image"),
    });
    expect(await frame()).toContain("esc hide");
    setup.mockInput.pressKey("v", { ctrl: true });
    await settle();
    const f = await frame();
    expect(f).toContain("Pasted image");
    expect(f).toContain("tab to focus");
    setup.mockInput.pressEnter();
    expect(calls.promptImages[0]?.length).toBe(1);
  });

  test("a restored session (replayed, no turn_end) rebuilds the tray", async () => {
    const { frameWhere } = await mounted({
      events: [
        { type: "message_chunk", sessionId: SID, role: "user", messageId: "u1", text: "go" },
        agent(reply),
      ],
    });
    const f = await frameWhere((f) => f.includes("Pushed.") && BAND.test(f));
    expect(f).toContain("1 of 3");
    expect(f).not.toContain("Your move:");
  });

  test("it never takes focus from a non-empty input", async () => {
    const { setup, log, frame, calls } = await mounted();
    await setup.mockInput.typeText("draft");
    log.appendAll(finished);
    const f = await frame();
    expect(BAND.test(f)).toBe(true);
    expect(f).toContain("tab to focus");
    await setup.mockInput.typeText("!");
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual(["draft!"]);
  });

  test("sending the next prompt clears it", async () => {
    const { setup, frame, calls } = await mounted({ events: finished });
    expect(BAND.test(await frame())).toBe(true);
    await setup.mockInput.typeText("next");
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual(["next"]);
    expect(BAND.test(await frame())).toBe(false);
  });

  test("a cancelled turn makes no tray", async () => {
    const { frameWhere } = await mounted({ events: [prompt(), agent(reply), end("cancelled")] });
    const f = await frameWhere((f) => f.includes("Pushed."));
    expect(BAND.test(f)).toBe(false);
  });

  test("the tray is per tab", async () => {
    const { addTab, tabs, frame } = await mounted({ events: finished });
    expect(BAND.test(await frame())).toBe(true);
    addTab("t2", "s2", [prompt("s2"), agent("Plain.", "s2"), end("end_turn", "s2")]);
    expect(BAND.test(await frame())).toBe(false);
    tabs.selectIndex(0);
    expect(await frame()).toContain("1 of 3");
  });
});

describe("compact tray (the ticker column)", () => {
  const theme = createTheme("dark", "truecolor");
  const STEPS = [
    "Decide on AGENTS.md: fix the two references and commit it, or delete it",
    "Run the gates: cd code && bun run test && bun run typecheck && bun run lint",
    "Do the visual check",
  ];
  const COLUMN = TICKER_DEFAULT_WIDTH - 2 * GUTTER;
  /** The tray in a column of a wider screen, so anything past the column shows up. */
  const draw = async (
    steps: string[],
    cursor = 0,
    focused = false,
    opts: { rows?: number; onPick?: (i: number) => void } = {},
  ) => {
    const setup = await testRender(
      () => (
        <ThemeContext.Provider value={theme}>
          <box width={COLUMN} flexDirection="column">
            <YourMoveTray
              compact
              steps={steps}
              cursor={cursor}
              focused={focused}
              width={COLUMN}
              {...(opts.rows !== undefined ? { rows: opts.rows } : {})}
              onFocus={() => {}}
              onPick={opts.onPick ?? (() => {})}
            />
          </box>
        </ThemeContext.Provider>
      ),
      { width: 40, height: 40 },
    );
    await setup.renderOnce();
    return { setup, lines: setup.captureCharFrame().split("\n") };
  };

  test("inline markdown in a step is drawn as plain words", async () => {
    const { lines } = await draw(["Fix `a.md` now"]);
    const all = lines.join("\n");
    expect(all).toContain("Fix a.md now");
    expect(all).not.toContain("`");
  });

  test("a one-row band: the chip and title, then n/N; no dots, no key hint", async () => {
    const { lines } = await draw(STEPS, 0, true);
    expect(lines[0]).toMatch(/^ +› +your move +1\/3 *$/);
    expect(lines[0]?.trimEnd().length).toBeLessThanOrEqual(COLUMN);
    const all = lines.join("\n");
    expect(all).not.toContain("●");
    expect(all).not.toContain("esc hide");
    expect(all).not.toContain("tab to focus");
    expect((await draw(STEPS, 2)).lines[0]).toContain("3/3");
  });

  test("every step shows in full, wrapped inside the column, a blank row between steps", async () => {
    const { lines } = await draw(STEPS);
    for (const line of lines) expect(line.slice(COLUMN).trim()).toBe("");
    const body = lines.slice(1).map((l) => l.trim());
    const text = body.join(" ").replace(/\s+/g, " ").trim();
    expect(text).toBe(STEPS.map((s, i) => `${i + 1} ${s}`).join(" "));
    // The first step's wrapped rows, a blank row, then the second step.
    const second = body.findIndex((l) => l.startsWith("2 "));
    expect(second).toBeGreaterThan(1);
    expect(body[second - 1]).toBe("");
    expect(body[second - 2]).not.toBe("");
  });

  test("a word longer than the column breaks across rows", async () => {
    const path = "/Users/alice/Projects/acmesite/app/xy.ts";
    expect(path.length).toBe(40);
    const { lines } = await draw([`Open ${path} and read it`]);
    for (const line of lines) expect(line.slice(COLUMN).trim()).toBe("");
    expect(lines.slice(1).join("").replace(/\s+/g, "")).toContain(path);
  });

  test("the lit step's rows are on sel while focused; the others stay raised", async () => {
    const { setup, lines } = await draw(STEPS, 1, true);
    const rowOf = (n: string) => lines.findIndex((l) => l.trimStart().startsWith(`${n} `));
    const bgAt = (y: number, x: number) =>
      hex(setup.captureSpans().lines[y]?.spans.flatMap((s) => [...s.text].map(() => s.bg))[x]);
    expect(bgAt(rowOf("2"), TEXT)).toBe(theme.sel);
    expect(bgAt(rowOf("2") + 1, TEXT)).toBe(theme.sel);
    expect(bgAt(rowOf("1"), TEXT)).toBe(theme.raised);
  });

  test("short of rows, the lit last step shows under a … row; earlier steps give way", async () => {
    const { lines } = await draw(STEPS, 2, true, { rows: 6 });
    const all = lines.join("\n");
    expect(lines[0]).toContain("3/3");
    expect(lines[1]?.trim()).toBe("…");
    expect(lines[2]?.trim()).toBe("3 Do the visual");
    expect(lines[3]?.trim()).toBe("check");
    expect(all).not.toContain("Run the gates");
    expect(all).not.toContain("Decide on");
  });

  test("short of rows, with the cursor on step 1, step 1 shows and no … row", async () => {
    const { lines } = await draw(STEPS, 0, true, { rows: 6 });
    expect(lines[1]?.trim()).toMatch(/^1 Decide on/);
    expect(lines.join("\n")).not.toContain("…");
  });

  test("a click on a step picks it by index", async () => {
    const picked: number[] = [];
    const { setup, lines } = await draw(STEPS, 0, false, { onPick: (i) => picked.push(i) });
    const y = lines.findIndex((l) => l.trimStart().startsWith("2 "));
    await setup.mockMouse.click(TEXT, y);
    expect(picked).toEqual([1]);
  });
});
