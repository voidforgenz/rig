import { afterEach, describe, expect, test } from "bun:test";
import { TICKER_DEFAULT_WIDTH } from "../../../src/persist/layout.ts";
import type { RigEventBody } from "../../../src/state/events.ts";
import { bigDigits } from "../../../src/text/format.ts";
import { GUTTER } from "../../../src/ui/theme/spacing.ts";
import { type mountApp as Mount, mountApp } from "../../support/ui.tsx";

let current: Awaited<ReturnType<typeof Mount>> | undefined;
afterEach(() => {
  current?.setup.renderer.destroy();
  current = undefined;
});
const mount = async (opts: Parameters<typeof mountApp>[0] = {}) => {
  current = await mountApp(opts);
  return current;
};

const MODELS = {
  models: [
    { name: "qwen3.5:9b", size: 6.6e9 },
    { name: "qwen3-coder:latest", size: 18.6e9 },
  ],
  preferred: "qwen3-coder:latest",
};

describe("opening a local tab", () => {
  test("ctrl+n has New local session under New session; it opens the model picker", async () => {
    const { setup, calls, frameWhere } = await mount({ localModels: MODELS });
    setup.mockInput.pressKey("n", { ctrl: true });
    const f = await frameWhere((x) => x.includes("new tab"));
    expect(f.indexOf("New session")).toBeLessThan(f.indexOf("New local session"));
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    const picker = await frameWhere((x) => x.includes("qwen3.5:9b"));
    expect(picker).toContain("local model");
    expect(picker).toContain("18.6 GB");
    expect(calls.newTabs).toBe(0);
  });

  test("/local opens the picker with the preferred model preselected; enter opens it", async () => {
    const { setup, calls, frameWhere } = await mount({ localModels: MODELS });
    await setup.mockInput.typeText("/local");
    setup.mockInput.pressEnter();
    await frameWhere((x) => x.includes("qwen3.5:9b"));
    setup.mockInput.pressEnter();
    expect(calls.localOpens).toEqual(["qwen3-coder:latest"]);
    expect(calls.prompts).toEqual([]);
  });

  test("arrows choose another model", async () => {
    const { setup, calls, frameWhere } = await mount({ localModels: MODELS });
    await setup.mockInput.typeText("/local");
    setup.mockInput.pressEnter();
    await frameWhere((x) => x.includes("qwen3.5:9b"));
    setup.mockInput.pressArrow("up");
    setup.mockInput.pressEnter();
    expect(calls.localOpens).toEqual(["qwen3.5:9b"]);
  });

  test("preferred model not installed: the first is preselected", async () => {
    const { setup, calls, frameWhere } = await mount({
      localModels: { ...MODELS, preferred: "gone" },
    });
    await setup.mockInput.typeText("/local");
    setup.mockInput.pressEnter();
    await frameWhere((x) => x.includes("qwen3.5:9b"));
    setup.mockInput.pressEnter();
    expect(calls.localOpens).toEqual(["qwen3.5:9b"]);
  });

  test("listing fails: the window says so, and enter does nothing", async () => {
    const { setup, calls, frameWhere } = await mount({ localModels: new Error("connect failed") });
    await setup.mockInput.typeText("/local");
    setup.mockInput.pressEnter();
    const f = await frameWhere((x) => x.includes("Couldn't list"));
    expect(f).toContain("Couldn't list local models: connect failed");
    setup.mockInput.pressEnter();
    expect(calls.localOpens).toEqual([]);
  });

  test("no configured model: the window says what to do", async () => {
    const { setup, frameWhere } = await mount({
      width: 140 + TICKER_DEFAULT_WIDTH,
      localModels: { models: [], preferred: "x" },
    });
    await setup.mockInput.typeText("/local");
    setup.mockInput.pressEnter();
    const f = await frameWhere((x) => x.includes("No local models"));
    expect(f).toContain("No local models configured. Add one to local.models in config.toml.");
  });

  test("rows show the display name, the size and whether it is downloaded", async () => {
    const { setup, frameWhere } = await mount({
      localModels: {
        models: [
          { name: "unsloth/Qwen3.6-35B-A3B-GGUF:UD-Q4_K_M", label: "Qwen3.6-35B-A3B" },
          { name: "acme/Tiny-GGUF:Q4_K_M", label: "Tiny" },
          { name: "acme/Mystery-GGUF:Q4_K_M", label: "Mystery" },
        ],
        preferred: "unsloth/Qwen3.6-35B-A3B-GGUF:UD-Q4_K_M",
        details: [
          Promise.resolve({
            name: "unsloth/Qwen3.6-35B-A3B-GGUF:UD-Q4_K_M",
            label: "Qwen3.6-35B-A3B",
            size: 22.1e9,
            downloaded: true,
          }),
          Promise.resolve({
            name: "acme/Tiny-GGUF:Q4_K_M",
            label: "Tiny",
            size: 2.5e9,
            downloaded: false,
          }),
          // Offline and not downloaded: nothing known about the size.
          Promise.resolve({
            name: "acme/Mystery-GGUF:Q4_K_M",
            label: "Mystery",
            downloaded: false,
          }),
        ],
      },
    });
    await setup.mockInput.typeText("/local");
    setup.mockInput.pressEnter();
    const f = await frameWhere((x) => x.includes("22.1 GB"));
    const line = (name: string) => f.split("\n").find((l) => l.includes(name)) ?? "";
    expect(line("Qwen3.6-35B-A3B")).toContain("22.1 GB · downloaded");
    expect(line("Tiny")).toContain("2.5 GB · not downloaded");
    expect(line("Mystery")).toContain("not downloaded");
    expect(line("Mystery")).not.toContain("GB");
    expect(f).not.toContain("0.0 GB");
    expect(f).not.toContain("unsloth/");
  });

  test("the picker shows its rows before any size has arrived, then fills them in", async () => {
    let arrive: (row: { name: string; label: string; size: number; downloaded: boolean }) => void =
      () => {};
    const row = new Promise<{ name: string; label: string; size: number; downloaded: boolean }>(
      (resolve) => {
        arrive = resolve;
      },
    );
    const { setup, calls, frameWhere } = await mount({
      localModels: {
        models: [{ name: "acme/Tiny-GGUF:Q4_K_M", label: "Tiny" }],
        preferred: "acme/Tiny-GGUF:Q4_K_M",
        details: [row],
      },
    });
    await setup.mockInput.typeText("/local");
    setup.mockInput.pressEnter();
    const early = await frameWhere((x) => x.includes("Tiny"));
    expect(early).toContain("Tiny");
    expect(early).not.toContain("GB");
    expect(early).not.toContain("Loading");
    // Enter works before the sizes are in.
    arrive({ name: "acme/Tiny-GGUF:Q4_K_M", label: "Tiny", size: 2.5e9, downloaded: false });
    const late = await frameWhere((x) => x.includes("2.5 GB"));
    expect(late).toContain("2.5 GB · not downloaded");
    setup.mockInput.pressEnter();
    expect(calls.localOpens).toEqual(["acme/Tiny-GGUF:Q4_K_M"]);
  });

  test("a row that fails to resolve keeps its place", async () => {
    const { setup, frameWhere } = await mount({
      localModels: {
        models: [{ name: "acme/Tiny-GGUF:Q4_K_M", label: "Tiny" }],
        preferred: "acme/Tiny-GGUF:Q4_K_M",
        details: [
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("offline")), 20)),
        ],
      },
    });
    await setup.mockInput.typeText("/local");
    setup.mockInput.pressEnter();
    await frameWhere((x) => x.includes("Tiny"));
    await Bun.sleep(40);
    expect(await frameWhere((x) => x.includes("Tiny"))).toContain("Tiny");
  });

  test("esc closes the picker without opening anything", async () => {
    const { setup, calls, frameWhere, pressEsc, frame } = await mount({ localModels: MODELS });
    await setup.mockInput.typeText("/local");
    setup.mockInput.pressEnter();
    await frameWhere((x) => x.includes("local model"));
    pressEsc();
    expect(await frame()).not.toContain("local model");
    expect(calls.localOpens).toEqual([]);
  });
});

describe("a local tab", () => {
  const localTab = async (
    opts: Parameters<typeof mountApp>[0] = {},
    events: RigEventBody[] = [],
  ) => {
    const app = await mount({ localModels: MODELS, ...opts });
    app.addTab("t2", "s2", events, "qwen3-coder:latest");
    return app;
  };

  test("header and tab bar say local and name the model", async () => {
    const { frameWhere } = await localTab();
    const f = await frameWhere((x) => x.includes("2 qwen3-coder:latest local"));
    expect(f).toMatch(/2 qwen3-coder:latest local/);
    expect(f).toMatch(/1 claude(?! local)/);
  });

  test("a tab waiting on its model download says so in the header, in place of starting", async () => {
    const { tabs, addTab, frameWhere } = await mount({ localModels: MODELS });
    addTab("t2", "", [], "qwen3-coder:latest");
    tabs.setProgress("t2", "downloading Qwen3.6-35B-A3B 34%");
    const f = await frameWhere((x) => x.includes("downloading"));
    expect(f).toContain("local downloading Qwen3.6-35B-A3B 34%");
    expect(f).not.toContain("starting");
    tabs.setProgress("t2", undefined);
    expect(await frameWhere((x) => x.includes("starting"))).toContain("local starting");
  });

  test("a default tab's header still says claude", async () => {
    const { frame } = await mount();
    const f = await frame();
    expect(f.split("\n")[0]).toMatch(new RegExp(`^ {${GUTTER}}R I G +1 claude`));
    expect(f).not.toContain(" local");
  });

  test("ctrl+l lists the configured models, marks the current one, and enter on another switches", async () => {
    const { setup, calls, frameWhere } = await localTab();
    setup.mockInput.pressKey("l", { ctrl: true });
    const f = await frameWhere((x) => x.includes("qwen3.5:9b"));
    expect(f).toContain("local model");
    expect(f).not.toContain("Sonnet 5.5");
    expect(f).toContain("● qwen3-coder:latest");
    setup.mockInput.pressArrow("up");
    setup.mockInput.pressEnter();
    expect(calls.localSwitches).toEqual(["qwen3.5:9b"]);
    expect(calls.configs).toEqual([]);
  });

  test("alt+m does the same, since tmux-navigator setups take ctrl+l", async () => {
    const { setup, frameWhere } = await localTab();
    setup.mockInput.pressKey("m", { meta: true });
    const f = await frameWhere((x) => x.includes("local model"));
    expect(f).toContain("qwen3.5:9b");
  });

  test("alt+m types nothing into the input", async () => {
    const { setup, frame } = await localTab();
    setup.mockInput.pressKey("m", { meta: true });
    expect(await frame()).toContain("Ask Claude, or type / for commands");
  });

  test("/model does the same", async () => {
    const { setup, frameWhere } = await localTab();
    await setup.mockInput.typeText("/model");
    setup.mockInput.pressEnter();
    const f = await frameWhere((x) => x.includes("local model"));
    expect(f).not.toContain("Sonnet 5.5");
  });

  test("enter on the current model changes nothing", async () => {
    const { setup, calls, frameWhere } = await localTab();
    setup.mockInput.pressKey("l", { ctrl: true });
    await frameWhere((x) => x.includes("qwen3.5:9b"));
    setup.mockInput.pressEnter();
    expect(calls.localSwitches).toEqual([]);
  });

  test("while a turn runs the picker explains and won't switch", async () => {
    const { setup, calls, frameWhere } = await localTab({}, [
      { type: "user_prompt", sessionId: "s2", text: "go" },
    ]);
    setup.mockInput.pressKey("l", { ctrl: true });
    const f = await frameWhere((x) => x.includes("qwen3.5:9b"));
    expect(f).toContain("Cancel the running turn");
    setup.mockInput.pressArrow("up");
    setup.mockInput.pressEnter();
    expect(calls.localSwitches).toEqual([]);
  });

  test("a default tab's ctrl+l still shows Claude's models", async () => {
    const { setup, frameWhere } = await mount({ localModels: MODELS });
    setup.mockInput.pressKey("l", { ctrl: true });
    const f = await frameWhere((x) => x.includes("Sonnet 5.5"));
    expect(f).toContain("Sonnet 5.5");
    expect(f).not.toContain("local model");
  });

  test("a default tab's alt+m opens Claude's model picker", async () => {
    const { setup, frameWhere } = await mount({ localModels: MODELS });
    setup.mockInput.pressKey("m", { meta: true });
    const f = await frameWhere((x) => x.includes("Sonnet 5.5"));
    expect(f).toContain("Sonnet 5.5");
    expect(f).not.toContain("local model");
  });

  test("context: the preset's size drives the reading, not the adapter's 200K", async () => {
    const { frameWhere } = await localTab({}, [
      { type: "context_size", sessionId: "s2", size: 32_768 },
      { type: "usage", sessionId: "s2", used: 26_214, size: 200_000 },
    ]);
    const all = (x: string) => bigDigits("80").every((row) => x.includes(row));
    const f = await frameWhere(all);
    expect(all(f)).toBe(true);
    expect(f).toContain("near limit");
    expect(f).not.toContain("compact soon");
  });

  test("context size unknown: never a percent of the adapter's 200K", async () => {
    const { frame } = await localTab({}, [
      { type: "context_size", sessionId: "s2", size: null },
      { type: "usage", sessionId: "s2", used: 100_000, size: 200_000 },
    ]);
    expect(await frame()).not.toContain("50%");
  });
});
