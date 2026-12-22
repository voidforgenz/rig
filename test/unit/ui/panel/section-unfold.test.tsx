import { describe, expect, test } from "bun:test";
import { SyntaxStyle } from "@opentui/core";
import { testRender, useRenderer } from "@opentui/solid";
import { createSignal } from "solid-js";
import type { AssumptionEntry } from "../../../../src/state/assumptions.ts";
import { initialObserver } from "../../../../src/state/observer.ts";
import { Panel as RealPanel } from "../../../../src/ui/panel/panel.tsx";
import type { PanelProps } from "../../../../src/ui/panel/props.ts";
import { createTheme } from "../../../../src/ui/theme/theme.ts";
import { ThemeContext } from "../../../../src/ui/theme/theme-context.ts";

const theme = createTheme("dark", "truecolor");

const claim = (i: number): AssumptionEntry => ({
  id: `agent:m${i}:0`,
  source: "agent",
  text: `claim number ${i} holds`,
  cites: [`m${i}`],
  sessionId: "m",
  at: 100_000,
});

const props = (n: number, tick: number): Omit<PanelProps, "syntax"> => ({
  subagents: { mainSessionId: "m", byId: {}, order: [] },
  project: "acme-api",
  context: { sessionId: "m" },
  waiting: [],
  windowFocused: false,
  risk: [],
  health: { metrics: undefined, signals: [], boot: [] },
  observer: initialObserver("m"),
  assumptions: Array.from({ length: n }, (_, i) => claim(n - 1 - i)),
  observerBand: () => "waiting",
  changes: [],
  turns: [],
  notes: { text: "" },
  collapsed: ["health", "changes", "earlier", "risk", "agents", "observer", "notes"],
  motion: true,
  openedAt: { assumptions: 0 },
  tick,
  now: 200_000,
});

describe("a section after its unfold", () => {
  for (const n of [1, 2, 66]) {
    test(`${n} open: the newest claim and its source show once the unfold ends`, async () => {
      const [tick, setTick] = createSignal(2);
      const setup = await testRender(
        () => (
          <ThemeContext.Provider value={theme}>
            <RealPanel
              {...props(n, tick())}
              tick={tick()}
              width={58}
              syntax={SyntaxStyle.fromStyles({}, useRenderer().nativeScene)}
            />
          </ThemeContext.Provider>
        ),
        { width: 58, height: 40 },
      );
      await setup.renderOnce();
      setTick(20);
      await setup.renderOnce();
      await setup.renderOnce();
      const frame = setup.captureCharFrame();
      expect(frame).toContain(`claim number ${n - 1} holds`);
      expect(frame).toContain("stated by Claude");
    });
  }
});
