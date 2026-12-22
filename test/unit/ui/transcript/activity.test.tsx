import { describe, expect, test } from "bun:test";
import { createEventLog } from "../../../../src/state/event-log.ts";
import type { RigEventBody } from "../../../../src/state/events.ts";
import { initialTranscript, reduceTranscript } from "../../../../src/state/transcript.ts";
import { durationLabel } from "../../../../src/text/format.ts";
import {
  activity,
  playfulVerb,
  QUIET_MS,
  QUIET_WARN_MS,
} from "../../../../src/ui/transcript/liveness.ts";
import { mountApp, permission, SID } from "../../../support/ui.tsx";

const prompt: RigEventBody = { type: "user_prompt", sessionId: SID, text: "go" };
const thought: RigEventBody = {
  type: "message_chunk",
  sessionId: SID,
  role: "thought",
  messageId: "m1",
  text: "hmm",
};
const reply: RigEventBody = {
  type: "message_chunk",
  sessionId: SID,
  role: "agent",
  messageId: "m2",
  text: "ok",
};
const bash = (status: "in_progress" | "completed"): RigEventBody => ({
  type: "tool_call",
  sessionId: SID,
  toolCallId: "b1",
  title: "git push",
  status,
});

/** The transcript after these events, the first logged at t=1000. */
function fold(bodies: RigEventBody[]) {
  const log = createEventLog({ now: () => 1_000 });
  return log.appendAll(bodies).reduce(reduceTranscript, initialTranscript(SID));
}
const input = (bodies: RigEventBody[], extra: { waiting?: boolean; now?: number } = {}) => {
  const tr = fold(bodies);
  return {
    items: tr.items,
    times: tr.times,
    lastUpdateAt: 1_000,
    waiting: extra.waiting ?? false,
    now: extra.now ?? 35_000,
  };
};

describe("activity", () => {
  test("thinking, running, writing, waiting", () => {
    expect(activity(input([prompt, thought])).verb).toBe(playfulVerb(1_000));
    expect(activity(input([prompt])).verb).toBe(playfulVerb(1_000));
    expect(activity(input([prompt, bash("in_progress")])).verb).toBe("running git push");
    expect(activity(input([prompt, bash("completed")])).verb).toBe(playfulVerb(1_000));
    expect(activity(input([prompt, reply])).verb).toBe("writing");
    expect(activity(input([prompt, bash("in_progress")], { waiting: true })).verb).toBe(
      "waiting for you",
    );
  });

  test("elapsed counts from the last user prompt", () => {
    expect(activity(input([prompt, thought], { now: 35_000 })).elapsedMs).toBe(34_000);
  });

  test("quiet appears at 20s muted and turns warn at 90s", () => {
    const base = { items: [], times: {}, waiting: false };
    expect(QUIET_MS).toBe(20_000);
    expect(QUIET_WARN_MS).toBe(90_000);
    expect(activity({ ...base, lastUpdateAt: 0, now: 19_999 }).quiet).toBeUndefined();
    expect(activity({ ...base, lastUpdateAt: 0, now: 24_000 }).quiet).toEqual({
      ms: 24_000,
      level: "muted",
    });
    expect(activity({ ...base, lastUpdateAt: 0, now: 90_000 }).quiet?.level).toBe("warn");
  });

  test("no quiet marker while waiting on a permission", () => {
    const base = { items: [], times: {}, lastUpdateAt: 0, now: 120_000 };
    expect(activity({ ...base, waiting: true }).quiet).toBeUndefined();
  });
});

describe("playfulVerb", () => {
  const verbs = ["tinkering", "pondering", "brewing", "noodling", "scheming", "untangling"];

  test("is one of the six verbs and steady for a seed", () => {
    for (const seed of [0, 999, 1_000, 5_000, 123_456_789, -4_000]) {
      expect(verbs).toContain(playfulVerb(seed));
      expect(playfulVerb(seed)).toBe(playfulVerb(seed));
    }
    expect(playfulVerb(0)).toBe("tinkering");
    expect(playfulVerb(1_000)).toBe("pondering");
  });

  test("activity seeds it from the last sent prompt, not a queued one", () => {
    const queued: RigEventBody = { type: "prompt_queued", text: "later" };
    const log = createEventLog({ now: () => 3_000 });
    const tr = log.appendAll([prompt, queued]).reduce(reduceTranscript, initialTranscript(SID));
    const out = activity({ items: tr.items, times: tr.times, waiting: false, now: 9_000 });
    expect(out.verb).toBe(playfulVerb(3_000));
  });
});

describe("activity line details", () => {
  test("a quiet marker is t.muted at the muted level and t.warn at warn", async () => {
    const hex = (b?: Uint16Array) =>
      b && `#${[b[0], b[1], b[2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`;
    for (const [now, token] of [
      [25_000, "muted"],
      [100_000, "warn"],
    ] as const) {
      const { setup, frame, theme } = await mountApp({
        width: 200,
        events: [prompt, thought],
        now: () => now,
      });
      await frame();
      const spans = setup.captureSpans().lines.flatMap((l) => l.spans);
      const quiet = spans.find((sp) => sp.text.includes("quiet"));
      expect(hex(quiet?.fg?.buffer)).toBe(theme[token]);
    }
  });

  test("the verb strips control sequences from the tool name", () => {
    const hostile: RigEventBody = {
      type: "tool_call",
      sessionId: SID,
      toolCallId: "b1",
      title: "git \u001b[31mpush",
      status: "in_progress",
    };
    expect(activity(input([prompt, hostile])).verb).toBe("running git push");
  });
});

describe("durationLabel", () => {
  test("nothing under a second, else the elapsed format", () => {
    expect(durationLabel(999)).toBeUndefined();
    expect(durationLabel(8_000)).toBe("8s");
    expect(durationLabel(120_000)).toBe("2m 00s");
  });
});

describe("liveness in the app", () => {
  test("activity sits in the footer line under the input block, one line with the model", async () => {
    const { frame } = await mountApp({
      width: 200,
      height: 40,
      events: [prompt, bash("in_progress")],
      now: () => 13_000,
    });
    const lines = (await frame()).split("\n");
    const input = lines.findIndex((l) => l.includes("Ask Claude"));
    const at = lines.findIndex((l) => l.includes("running git push"));
    // The prompt row, then the block's padding row, then the footer.
    expect(at).toBe(input + 2);
    expect(lines[at]).toMatch(
      /[⣾⣽⣻⢿⡿⣟⣯⣷] running git push · \d+s .*Opus 5\.5 · Manual {4}(?:│.*)?$/,
    );
    expect(lines.filter((l) => l.includes("running git push"))).toHaveLength(1);
  });

  test("the input is one raised block: padding, prompt, padding, footer, padding", async () => {
    const { frame, setup, theme } = await mountApp({ width: 160, height: 40, events: [] });
    const lines = (await frame()).split("\n");
    const input = lines.findIndex((l) => l.includes("Ask Claude"));
    // The ticker column and its edge (its foot beside the block), the strip, then the block.
    expect(lines[input]).toMatch(/^.{27} {4}› {2}Ask Claude/);
    expect(lines[input]?.slice(27).split("│")[0]).not.toMatch(/[┌┐└┘│]/);
    for (const row of [input - 1, input + 1]) {
      expect(lines[row]?.slice(27).split("│")[0]?.trim()).toBe("");
    }
    expect(lines[input + 2]).toContain("Opus 5.5");
    const bgAt = (y: number) => {
      // The span under the input block's first column: past the ticker and the strip.
      let col = 0;
      const s = setup.captureSpans().lines[y]?.spans.find((span) => {
        col += span.width;
        return col > 29;
      })?.bg?.buffer;
      return s
        ? `#${[s[0], s[1], s[2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`
        : "";
    };
    for (const row of [input - 1, input, input + 1, input + 2, input + 3])
      expect(bgAt(row)).toBe(theme.raised);
    // The padding row under the footer is empty.
    expect(lines[input + 3]?.split("│")[0]?.trim()).toBe("");
    // The strip's padding rows, on the sunken frame, above and below the block.
    expect(bgAt(input - 2)).toBe(theme.sunken);
    expect(bgAt(input + 4)).toBe(theme.sunken);
  });

  test("an idle tab has no activity line", async () => {
    const { frame } = await mountApp({
      events: [prompt, reply, { type: "turn_end", sessionId: SID, stopReason: "end_turn" }],
    });
    const f = await frame();
    expect(f).not.toContain("writing ·");
    expect(f).not.toContain("quiet");
  });

  test("the line shows quiet after silence", async () => {
    const { frame } = await mountApp({ events: [prompt, thought], now: () => 25_000 });
    expect(await frame()).toContain(`⣾ ${playfulVerb(1_000)} · 24s · quiet 24s`);
  });

  test("a streaming thought spins; a finished one says thought for 8s", async () => {
    let at = 1_000;
    const { log, frame } = await mountApp({ events: [], now: () => 9_000, logNow: () => at });
    log.append(prompt);
    log.append(thought);
    expect(await frame()).toContain("▸ thinking ⣾ 8s");
    at = 9_000;
    log.append(bash("in_progress"));
    expect(await frame()).toContain("▸ thought for 8s");
  });

  test("a sub-second span shows no duration", async () => {
    const { frame } = await mountApp({
      events: [prompt, thought, bash("completed")],
    });
    const f = await frame();
    expect(f).toContain("▸ thought");
    expect(f).not.toContain("thought for");
  });

  test("a running tool row shows spinner and elapsed", async () => {
    const { frame } = await mountApp({ events: [prompt, bash("in_progress")], now: () => 13_000 });
    expect(await frame()).toContain("⣾ git push  12s");
  });

  test("a running tab shows a spinner before its title, active or not", async () => {
    const { addTab, tabs, frame } = await mountApp({});
    addTab("t2", "s2", [{ type: "user_prompt", sessionId: "s2", text: "go" }]);
    expect(await frame()).toMatch(/1 claude.*2 ⣾ /);
    tabs.selectIndex(0);
    const bar = (await frame()).split("\n").find((l) => l.includes("1 ")) ?? "";
    expect(bar).toContain("2 ⣾ ");
    expect(bar).not.toContain("1 ⣾");
  });

  test("a running active tab shows it too", async () => {
    const { frame } = await mountApp({ events: [prompt] });
    expect(await frame()).toMatch(/1 ⣾ /);
  });

  test("a question wait shows elapsed", async () => {
    const { frame } = await mountApp({
      events: [
        { type: "question", sessionId: SID, toolCallId: "q1", message: "Rename?", questions: [] },
      ],
      now: () => 121_000,
    });
    expect(await frame()).toContain("· Ask Rename? waiting for you · 2m 00s");
  });

  test("tick rate: 1 fps for a runner phase, spinner speed for a running tab", async () => {
    let now = 13_000;
    const { setRunner, frame, clock, addTab, tabs } = await mountApp({
      layout: { panelWidth: 58, tickerWidth: 26, collapsed: [] },
      height: 70,
      width: 160,
      now: () => now,
    });
    setRunner({ phase: "starting" });
    await frame();
    now = 21_000;
    clock.advance(150);
    const band = async () =>
      ((await frame()).split("\n").find((l) => /│ +[▸▾] observer /.test(l)) ?? "").trimEnd();
    expect(await band()).not.toContain("8s");
    clock.advance(1_000);
    expect(await band()).toContain("starting · 8s");
    setRunner({ phase: "ready", baseUrl: "http://127.0.0.1:1", key: "k" });
    addTab("t2", "s2", [{ type: "user_prompt", sessionId: "s2", text: "go" }]);
    tabs.selectIndex(0);
    await frame();
    clock.advance(250);
    const bar = (await frame()).split("\n").find((l) => l.includes("1 ")) ?? "";
    expect(bar).not.toContain("2 ⣾ ");
  });

  test("a pending permission row says waiting for you with elapsed", async () => {
    const { frame } = await mountApp({ events: [permission()], now: () => 121_000 });
    expect(await frame()).toContain("waiting for you · 2m 00s");
  });

  test("no quiet marker while a permission is pending", async () => {
    const { frame } = await mountApp({ events: [prompt, permission()], now: () => 121_000 });
    const f = await frame();
    expect(f).toContain("⣾ waiting for you · 2m 00s");
    expect(f).not.toContain("quiet");
  });

  test("OBSERVER band: starting · 8s", async () => {
    let now = 13_000;
    const { setRunner, frame, clock } = await mountApp({
      layout: { panelWidth: 58, tickerWidth: 26, collapsed: [] },
      height: 70,
      width: 160,
      now: () => now,
    });
    setRunner({ phase: "starting" });
    await frame();
    now = 21_000;
    clock.advance(1_100);
    const f = await frame();
    const line = f.split("\n").find((l) => /│ +[▸▾] observer /.test(l)) ?? "";
    expect(line).toContain("starting · 8s");
  });

  test("OBSERVER band: downloading keeps its start across percent changes", async () => {
    let now = 13_000;
    const { setRunner, frame, clock } = await mountApp({
      layout: { panelWidth: 58, tickerWidth: 26, collapsed: [] },
      height: 70,
      width: 160,
      now: () => now,
    });
    setRunner({ phase: "downloading", what: "Qwen3", percent: 10 });
    await frame();
    now = 83_000;
    clock.advance(1_100);
    setRunner({ phase: "downloading", what: "Qwen3", percent: 42 });
    now = 84_000;
    clock.advance(1_100);
    await frame();
    const f = await frame();
    const line = f.split("\n").find((l) => /│ +[▸▾] observer /.test(l)) ?? "";
    expect(line).toContain("downloading Qwen3 42% · 1m 11s");
  });
});
