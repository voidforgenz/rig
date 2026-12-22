import { describe, expect, test } from "bun:test";
import { mountApp, permission, SID } from "../../../support/ui.tsx";

const settle = () => Bun.sleep(5);
const NAMES = ["planwriters", "marketing-skills"];
const TEXT =
  "/do works best with these Claude Code plugins: planwriters, marketing-skills. Install them now? They go to your Claude Code config (user scope).";

/** The window's rows joined, so wrapped prose matches. */
const joined = (f: string) =>
  f
    .split("\n")
    .map((l) => l.replace(/[│╭╮╰╯─█]/g, " ").trim())
    .join(" ")
    .replace(/\s+/g, " ");

function hex(rgba: { buffer: ArrayLike<number> } | undefined): string | undefined {
  const b = rgba?.buffer;
  if (!b) return undefined;
  return `#${[b[0], b[1], b[2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`;
}

async function focused(opts: Parameters<typeof mountApp>[0]) {
  const app = await mountApp(opts);
  await app.frame();
  app.setup.mockInput.pressTab();
  await app.frame();
  return app;
}

describe("plugin offer window", () => {
  test("docked with the offer text, an accent title band, and its keys once focused", async () => {
    const app = await focused({ pluginOffer: NAMES });
    const f = await app.frame();
    expect(f).toContain("claude code plugins");
    expect(joined(f)).toContain(TEXT);
    expect(f).toContain("y install · n/esc don't ask again");
    const title = app.setup
      .captureSpans()
      .lines.flatMap((l) => l.spans)
      .find((s) => s.text.trim() === "claude code plugins");
    expect(hex(title?.fg)).toBe(app.theme.accent);
    expect(hex(title?.bg)).toBe(app.theme.accentBand);
  });

  test("not shown without an offer", async () => {
    expect(await (await mountApp()).frame()).not.toContain("claude code plugins");
  });

  test("never focused on its own: typed-ahead y and Enter go to the input", async () => {
    const app = await mountApp({ pluginOffer: NAMES });
    let f = await app.frame();
    expect(f).toContain("tab to focus");
    await app.setup.mockInput.typeText("yes");
    app.setup.mockInput.pressEnter();
    await settle();
    f = await app.frame();
    expect(app.calls.prompts).toEqual(["yes"]);
    expect(app.calls.pluginInstalls).toBe(0);
    expect(app.calls.pluginDeclines).toBe(0);
    expect(f).toContain("claude code plugins");
  });

  test("y installs and closes it", async () => {
    const app = await focused({ pluginOffer: NAMES });
    await app.setup.mockInput.typeText("y");
    await settle();
    expect(app.calls.pluginInstalls).toBe(1);
    expect(app.calls.pluginDeclines).toBe(0);
    expect(await app.frame()).not.toContain("claude code plugins");
  });

  test("Enter installs", async () => {
    const app = await focused({ pluginOffer: NAMES });
    app.setup.mockInput.pressEnter();
    await settle();
    expect(app.calls.pluginInstalls).toBe(1);
    expect(app.calls.prompts).toEqual([]);
    expect(await app.frame()).not.toContain("claude code plugins");
  });

  test("n declines and closes it; it is not offered again this run", async () => {
    const app = await focused({ pluginOffer: NAMES });
    await app.setup.mockInput.typeText("n");
    await settle();
    expect(app.calls.pluginDeclines).toBe(1);
    expect(app.calls.pluginInstalls).toBe(0);
    expect(await app.frame()).not.toContain("claude code plugins");
  });

  test("esc while focused declines", async () => {
    const app = await focused({ pluginOffer: NAMES });
    app.pressEsc();
    await settle();
    expect(app.calls.pluginDeclines).toBe(1);
    expect(app.calls.pluginInstalls).toBe(0);
    expect(await app.frame()).not.toContain("claude code plugins");
  });

  test("esc while not focused only closes it: nothing is recorded", async () => {
    const app = await mountApp({ pluginOffer: NAMES });
    await app.frame();
    app.pressEsc();
    await settle();
    expect(app.calls.pluginDeclines).toBe(0);
    expect(app.calls.pluginInstalls).toBe(0);
    expect(await app.frame()).not.toContain("claude code plugins");
  });

  test("a permission request outranks it; the offer comes back after, unfocused", async () => {
    const app = await mountApp({ pluginOffer: NAMES, events: [permission()] });
    let f = await app.frame();
    expect(f).toContain("permission");
    expect(f).not.toContain("claude code plugins");
    app.log.append({
      type: "permission_outcome",
      sessionId: SID,
      toolCallId: "tc1",
      optionId: "allow-once",
    });
    f = await app.frame();
    expect(f).toContain("claude code plugins");
    expect(f).toContain("tab to focus");
    await app.setup.mockInput.typeText("y");
    await settle();
    expect(app.calls.pluginInstalls).toBe(0);
  });

  test("waits behind the project config offer and follows it", async () => {
    const app = await focused({
      pluginOffer: NAMES,
      projectConfig: {
        path: "/p/.rig/config.toml",
        text: '[claude]\nmodel = "x"\n',
        trusted: false,
      },
    });
    let f = await app.frame();
    expect(f).toContain("project config");
    expect(f).not.toContain("claude code plugins");
    await app.setup.mockInput.typeText("n");
    await settle();
    f = await app.frame();
    expect(f).toContain("claude code plugins");
    expect(f).toContain("tab to focus");
    expect(app.calls.pluginDeclines).toBe(0);
  });
});
