import { afterEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { createSignal } from "solid-js";
import { emptyDictionary, type RedactState } from "../../../../src/privacy/redact.ts";
import { openPicker, type PickerState } from "../../../../src/state/redact-picker.ts";
import { Hud } from "../../../../src/ui/hud/hud.tsx";
import { RedactProvider } from "../../../../src/ui/redact-context.ts";
import { createTheme } from "../../../../src/ui/theme/theme.ts";
import { ThemeContext } from "../../../../src/ui/theme/theme-context.ts";
import { RedactPicker } from "../../../../src/ui/windows/redact-picker.tsx";
import { type mountApp as Mount, mountApp, SID } from "../../../support/ui.tsx";

const theme = createTheme("dark", "truecolor");

let current: Awaited<ReturnType<typeof Mount>> | undefined;
afterEach(() => {
  current?.setup.renderer.destroy();
  current = undefined;
});
const mount = async (opts: Parameters<typeof mountApp>[0] = {}) => {
  current = await mountApp(opts);
  return current;
};

async function pickerFrame(picker: PickerState): Promise<string> {
  const setup = await testRender(
    () => (
      <ThemeContext.Provider value={theme}>
        <RedactPicker picker={picker} />
      </ThemeContext.Provider>
    ),
    { width: 60, height: 12 },
  );
  await setup.renderOnce();
  const text = setup.captureCharFrame();
  setup.renderer.destroy();
  return text;
}

describe("RedactPicker", () => {
  test("renders the presets, a divider and the four switches with marks", async () => {
    const f = await pickerFrame(openPicker({ on: true, switches: ["me"] }));
    expect(f).toContain("● Default");
    expect(f).toContain("you & your machine");
    expect(f).toContain("everything");
    expect(f).toContain("[x] you & your machine");
    expect(f).toContain("[ ] which project");
    expect(f).toContain("[ ] secrets");
    expect(f).toContain("[ ] the work itself");
    expect(f).not.toContain("custom");
    expect(f.indexOf("Strict")).toBeLessThan(f.indexOf("which project"));
  });

  test("a custom mix says custom beside the switches", async () => {
    const f = await pickerFrame(openPicker({ on: true, switches: ["me", "work"] }));
    expect(f).toContain("custom");
    expect(f).not.toContain("● Default");
    expect(f).not.toContain("● Strict");
  });

  test("off selects Off and keeps the saved marks", async () => {
    const f = await pickerFrame(openPicker({ on: false, switches: ["project"] }));
    expect(f).toContain("● Off");
    expect(f).toContain("[x] which project");
  });
});

describe("/redact in the app", () => {
  test("opens a docked window titled redact with the hint line", async () => {
    const { setup, frameWhere } = await mount();
    await setup.mockInput.typeText("/redact");
    setup.mockInput.pressEnter();
    const f = await frameWhere((x) => x.includes("space toggle"));
    expect(f).toContain("redact");
    expect(f).toContain("space toggle · enter apply · esc cancel");
    expect(f).toContain("● Off");
  });

  test("pick Strict, Enter: the state is saved and the chip shows", async () => {
    const { setup, savedRedact, frameWhere, frame } = await mount({ width: 140 });
    expect(await frame()).not.toContain("REDACTED");
    await setup.mockInput.typeText("/redact");
    setup.mockInput.pressEnter();
    await frameWhere((x) => x.includes("space toggle"));
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressKey(" ");
    setup.mockInput.pressEnter();
    const f = await frameWhere((x) => x.includes("REDACTED"));
    expect(savedRedact).toEqual([{ on: true, switches: ["me", "project", "secrets", "work"] }]);
    expect(f).toContain("REDACTED · STRICT");
    expect(f).not.toContain("space toggle");
  });

  test("ticking one switch while on Default saves a custom set", async () => {
    const { setup, savedRedact, frameWhere } = await mount({
      width: 140,
      redact: { initial: { on: true, switches: ["me"] } },
    });
    await setup.mockInput.typeText("/redact");
    setup.mockInput.pressEnter();
    await frameWhere((x) => x.includes("space toggle"));
    for (let i = 0; i < 3; i++) setup.mockInput.pressArrow("down"); // Strict, you, project
    setup.mockInput.pressKey(" ");
    const f = await frameWhere((x) => x.includes("custom"));
    expect(f).toContain("[x] which project");
    setup.mockInput.pressEnter();
    await frameWhere((x) => !x.includes("space toggle"));
    expect(savedRedact).toEqual([{ on: true, switches: ["me", "project"] }]);
  });

  test("Esc drops the draft: nothing saved, chip unchanged", async () => {
    const { setup, savedRedact, frameWhere, pressEsc } = await mount({ width: 140 });
    await setup.mockInput.typeText("/redact");
    setup.mockInput.pressEnter();
    await frameWhere((x) => x.includes("space toggle"));
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressKey(" ");
    await frameWhere((x) => x.includes("● Default"));
    pressEsc();
    const f = await frameWhere((x) => !x.includes("space toggle"));
    expect(savedRedact).toEqual([]);
    expect(f).not.toContain("REDACTED");
  });

  test("unticking every switch and applying saves off with Default's switches", async () => {
    const { setup, savedRedact, frameWhere } = await mount({
      redact: { initial: { on: true, switches: ["me"] } },
    });
    await setup.mockInput.typeText("/redact");
    setup.mockInput.pressEnter();
    await frameWhere((x) => x.includes("space toggle"));
    setup.mockInput.pressArrow("down"); // Strict
    setup.mockInput.pressArrow("down"); // you & your machine
    setup.mockInput.pressKey(" ");
    setup.mockInput.pressEnter();
    await frameWhere((x) => !x.includes("space toggle"));
    expect(savedRedact).toEqual([{ on: false, switches: ["me"] }]);
  });
});

/** Ctrl+X, then Ctrl+R. */
function pressChord(setup: {
  mockInput: { pressKey(key: string, mods: { ctrl: boolean }): void };
}) {
  setup.mockInput.pressKey("x", { ctrl: true });
  setup.mockInput.pressKey("r", { ctrl: true });
}

describe("ctrl+x ctrl+r", () => {
  test("flips on and saves, keeping the switches", async () => {
    const { setup, savedRedact, frameWhere } = await mount({
      width: 140,
      redact: { initial: { on: false, switches: ["me", "work"] } },
    });
    pressChord(setup);
    const f = await frameWhere((x) => x.includes("REDACTED"));
    expect(f).not.toContain("STRICT");
    expect(savedRedact).toEqual([{ on: true, switches: ["me", "work"] }]);
    pressChord(setup);
    await frameWhere((x) => !x.includes("REDACTED"));
    expect(savedRedact.at(-1)).toEqual({ on: false, switches: ["me", "work"] });
  });

  test("with no switches saved, it brings back Default", async () => {
    const { setup, savedRedact, frame } = await mount({
      redact: { initial: { on: false, switches: [] } },
    });
    pressChord(setup);
    await frame();
    expect(savedRedact).toEqual([{ on: true, switches: ["me"] }]);
  });

  test("does not reach the input: the key is prevented before the textarea sees it", async () => {
    const { setup, frameWhere, savedRedact } = await mount();
    await setup.mockInput.typeText("hello");
    // Registered after the app's own handler, so it sees the event once the app is done with it.
    const prevented: boolean[] = [];
    setup.renderer.keyInput.on("keypress", (key) => {
      if (key.ctrl && key.name === "r") prevented.push(key.defaultPrevented);
    });
    pressChord(setup);
    const f = await frameWhere((x) => x.includes("hello"));
    expect(f).toContain("hello");
    expect(prevented).toEqual([true]);
    expect(savedRedact).toHaveLength(1);
  });

  test("is swallowed while the redact picker is open: no change, no save, draft intact", async () => {
    const { setup, savedRedact, frameWhere, frame } = await mount({ width: 140 });
    await setup.mockInput.typeText("/redact");
    setup.mockInput.pressEnter();
    await frameWhere((x) => x.includes("space toggle"));
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressKey(" "); // draft: Default
    await frameWhere((x) => x.includes("● Default"));
    pressChord(setup);
    const f = await frame();
    expect(savedRedact).toEqual([]);
    expect(f).toContain("space toggle");
    expect(f).toContain("● Default");
    expect(f).not.toContain("REDACTED");
    setup.mockInput.pressEnter();
    await frameWhere((x) => !x.includes("space toggle"));
    expect(savedRedact).toEqual([{ on: true, switches: ["me"] }]);
  });

  test("falls through while the handoff editor owns the keyboard", async () => {
    const { setup, savedRedact, frameWhere, frame } = await mount({ handoffDraft: "a draft" });
    setup.mockInput.pressKey("g", { ctrl: true });
    await frameWhere((x) => x.includes("a draft"));
    pressChord(setup);
    const f = await frame();
    expect(savedRedact).toEqual([]);
    expect(f).not.toContain("REDACTED");
  });

  test("falls through while an Other answer is being typed", async () => {
    const { setup, log, savedRedact, frame } = await mount();
    log.append({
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
          choices: [{ value: "Postgres", label: "Postgres" }],
          customFieldId: "question_0_custom",
        },
      ],
    });
    await frame();
    await setup.mockInput.typeText("2"); // Other
    await setup.mockInput.typeText("Duck");
    expect(await frame()).toContain("Duck");
    pressChord(setup);
    const f = await frame();
    expect(savedRedact).toEqual([]);
    expect(f).not.toContain("REDACTED");
    expect(f).toContain("Duck");
  });

  test("is left alone while the notes editor owns the keyboard", async () => {
    const { setup, savedRedact, frameWhere, frame } = await mount();
    await setup.mockInput.typeText("/notes");
    setup.mockInput.pressEnter();
    await frameWhere((x) => x.includes("project notes"));
    pressChord(setup);
    await frame();
    expect(savedRedact).toEqual([]);
  });
});

describe("the REDACTED chip", () => {
  const hudFrame = async (state: RedactState, width: number, compact: boolean) => {
    const [signal] = createSignal(state);
    const [dictionary] = createSignal(emptyDictionary());
    const setup = await testRender(
      () => (
        <ThemeContext.Provider value={theme}>
          <RedactProvider state={signal} dictionary={dictionary}>
            <Hud
              turn={2}
              percent={38}
              cost={undefined}
              since={undefined}
              now={0}
              tasks={[]}
              compact={compact}
            />
          </RedactProvider>
        </ThemeContext.Provider>
      ),
      { width, height: compact ? 1 : 7 },
    );
    await setup.renderOnce();
    const text = setup.captureCharFrame();
    setup.renderer.destroy();
    return text;
  };
  const ALL = ["me", "project", "secrets", "work"] as const;

  test("absent while off", async () => {
    expect(await hudFrame({ on: false, switches: ["me"] }, 100, false)).not.toContain("REDACTED");
    expect(await hudFrame({ on: false, switches: ["me"] }, 100, true)).not.toContain("REDACTED");
  });

  test("full HUD: REDACTED, or REDACTED · STRICT with all four", async () => {
    const plain = await hudFrame({ on: true, switches: ["me"] }, 100, false);
    expect(plain).toContain("REDACTED");
    expect(plain).not.toContain("STRICT");
    const strict = await hudFrame({ on: true, switches: [...ALL] }, 100, false);
    expect(strict).toContain("REDACTED · STRICT");
    expect(strict).toContain("TURN");
  });

  test("compact HUD at 120, 80 and 40 columns", async () => {
    for (const width of [120, 80, 40]) {
      const plain = await hudFrame({ on: true, switches: ["me"] }, width, true);
      expect(plain).toContain("REDACTED");
      const strict = await hudFrame({ on: true, switches: [...ALL] }, width, true);
      expect(strict).toContain("REDACTED · STRICT");
    }
  });

  test("full HUD at a narrow width still shows it", async () => {
    expect(await hudFrame({ on: true, switches: [...ALL] }, 60, false)).toContain(
      "REDACTED · STRICT",
    );
  });
});
