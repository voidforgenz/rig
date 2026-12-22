import { describe, expect, test } from "bun:test";
import { SyntaxStyle } from "@opentui/core";
import { testRender, useRenderer } from "@opentui/solid";
import { initialObserver } from "../../../src/state/observer.ts";
import type { SubagentEntry } from "../../../src/state/subagents.ts";
import { initialTranscript } from "../../../src/state/transcript.ts";
import { Header } from "../../../src/ui/hud/header.tsx";
import { Panel as RealPanel } from "../../../src/ui/panel/panel.tsx";
import type { PanelProps } from "../../../src/ui/panel/props.ts";
import { createTheme } from "../../../src/ui/theme/theme.ts";
import { ThemeContext } from "../../../src/ui/theme/theme-context.ts";
import { ActivitySpans, activityWidth } from "../../../src/ui/transcript/activity.tsx";
import { GroupRow } from "../../../src/ui/transcript/group-row.tsx";

const theme = createTheme("dark", "truecolor");

type Setup = Awaited<ReturnType<typeof testRender>>;
const hex = (c?: { buffer: ArrayLike<number> }) =>
  c && `#${[0, 1, 2].map((i) => (c.buffer[i] ?? 0).toString(16).padStart(2, "0")).join("")}`;

/** Foreground of every cell in `glyph` runs, by screen position, left to right. */
function colours(setup: Setup, glyph: RegExp, rowHas = ""): Array<string | undefined> {
  return setup
    .captureSpans()
    .lines.filter((l) =>
      l.spans
        .map((x) => x.text)
        .join("")
        .includes(rowHas),
    )
    .flatMap((l) => l.spans)
    .flatMap((s) => [...s.text].filter((ch) => glyph.test(ch)).map(() => hex(s.fg)));
}

async function mount(node: () => import("solid-js").JSX.Element, width = 80) {
  const setup = await testRender(
    () => <ThemeContext.Provider value={theme}>{node()}</ThemeContext.Provider>,
    { width, height: 60 },
  );
  await setup.renderOnce();
  return setup;
}

const agent = (status: SubagentEntry["status"], over: Partial<SubagentEntry> = {}) =>
  ({
    sessionId: "a",
    status,
    startedAt: 0,
    transcript: initialTranscript("a"),
    agentType: "explore",
    ...(status === "running" ? {} : { endedAt: 199_000 }),
    ...over,
  }) as SubagentEntry;

type Props = Omit<PanelProps, "syntax">;

/** The panel with a bare syntax style: these tests draw no markdown. */
const Panel = (p: Props & { width: number }) => (
  <RealPanel {...p} syntax={SyntaxStyle.fromStyles({}, useRenderer().nativeScene)} />
);

const panelProps = (a: SubagentEntry, over: Partial<Props> = {}): Props => ({
  subagents: { mainSessionId: "m", byId: { a }, order: ["a"] },
  project: "acme-api",
  context: { sessionId: "m" },
  waiting: [],
  windowFocused: false,
  risk: [],
  health: { metrics: undefined, signals: [], boot: [] },
  observer: { ...initialObserver("m"), summaries: { a: "reading the router tests" } },
  assumptions: [],
  observerBand: () => "waiting",
  changes: [],
  turns: [],
  notes: { text: "" },
  collapsed: [],
  tick: 0,
  now: 200_000,
  ...over,
});

async function lane(a: SubagentEntry, tick: number, motion: boolean) {
  const setup = await mount(() => <Panel {...panelProps(a, { tick, motion })} width={38} />, 38);
  return colours(setup, /▰/);
}

describe("agent lane", () => {
  test("a running lane moves with motion on and holds still with it off", async () => {
    const run = agent("running");
    expect(await lane(run, 0, true)).not.toEqual(await lane(run, 5, true));
    expect(await lane(run, 0, false)).toEqual(await lane(run, 5, false));
  });

  test("a running lane is ten cells, three lit", async () => {
    const cells = await lane(agent("running"), 0, true);
    expect(cells).toHaveLength(10);
    expect(cells.filter((c) => c === theme.accent)).toHaveLength(3);
    expect(cells.filter((c) => c === theme.border)).toHaveLength(7);
  });

  test("done is all ok, failed all danger", async () => {
    expect(await lane(agent("done"), 3, true)).toEqual(Array(10).fill(theme.ok));
    expect(await lane(agent("failed"), 3, true)).toEqual(Array(10).fill(theme.danger));
  });

  test("a running summary shimmers with motion and stays muted without", async () => {
    const summary = /[a-z]/;
    const still = await mount(
      () => <Panel {...panelProps(agent("running"), { motion: false })} width={38} />,
      38,
    );
    expect(new Set(colours(still, summary, "3m 20s").slice(0, 16))).not.toContain(theme.fg);
    const seen = new Set<string | undefined>();
    for (let tick = 0; tick < 40; tick++) {
      const s = await mount(
        () => <Panel {...panelProps(agent("running"), { tick, motion: true })} width={38} />,
        38,
      );
      for (const c of colours(s, /[a-z]/, "3m 20s").slice(0, 16)) seen.add(c);
    }
    expect(seen).toContain(theme.fg);
  });
});

describe("activity verb", () => {
  const act = { verb: "thinking", elapsedMs: 4_000 };
  const verbColours = async (frame: number, motion: boolean) => {
    const setup = await mount(() => (
      <text>
        <ActivitySpans {...act} frame={frame} motion={motion} />
      </text>
    ));
    return { setup, verb: colours(setup, /[a-z]/).slice(0, "thinking".length) };
  };

  test("shimmers with motion and is muted without", async () => {
    expect((await verbColours(0, false)).verb).toEqual(Array(8).fill(theme.muted));
    const seen = new Set<string | undefined>();
    for (let f = 0; f < 30; f++) for (const c of (await verbColours(f, true)).verb) seen.add(c);
    expect(seen).toContain(theme.fg);
  });

  test("the rendered text is as wide as activityWidth says either way", async () => {
    for (const motion of [false, true]) {
      const { setup } = await verbColours(10, motion);
      const line = setup.captureCharFrame().split("\n")[0] ?? "";
      expect(line.trimEnd().length).toBe(activityWidth(act));
    }
  });
});

describe("group row", () => {
  const group = { key: "g", members: ["a"], attention: [], running: true, startedAt: 0 };
  const names = async (tick: number, motion: boolean) => {
    const setup = await mount(() => (
      <GroupRow
        group={group}
        labels={["git push"]}
        current="git push"
        tick={tick}
        motion={motion}
        now={4_000}
        onOpen={() => {}}
      />
    ));
    return colours(setup, /[a-z]/).slice(-30);
  };

  test("the running tool name shimmers with motion on, not off", async () => {
    expect(new Set(await names(0, false))).not.toContain(theme.fg);
    const seen = new Set<string | undefined>();
    for (let f = 0; f < 30; f++) for (const c of await names(f, true)) seen.add(c);
    expect(seen).toContain(theme.fg);
  });
});

describe("header chip", () => {
  const waiting = {
    a: {
      requests: [
        {
          kind: "permission" as const,
          sessionId: "s",
          toolCallId: "t",
          title: "Edit",
          at: 0,
          seq: 0,
        },
      ],
    },
  };
  const chipBg = async (frame: number, motion: boolean) => {
    const setup = await mount(() => (
      <Header
        tabs={{
          tabs: [{ id: "a", title: "claude", profile: "default", status: "idle", unseen: false }],
          activeId: "a",
        }}
        waiting={waiting}
        frame={frame}
        motion={motion}
        project="p"
      />
    ));
    const spans = setup.captureSpans().lines.flatMap((l) => l.spans);
    return hex(spans.find((s) => s.text.includes("!"))?.bg);
  };

  test("the ! chip breathes with motion on and holds with it off", async () => {
    expect(await chipBg(0, true)).not.toBe(await chipBg(4, true));
    expect(await chipBg(0, false)).toBe(await chipBg(4, false));
  });
});
