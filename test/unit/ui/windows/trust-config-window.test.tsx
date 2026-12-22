import { describe, expect, test } from "bun:test";
import { mountApp, permission, SID } from "../../../support/ui.tsx";

const settle = () => Bun.sleep(5);
const PATH = "/work/acme/.rig/config.toml";
const TEXT = '# our team settings\n[claude]\nmodel = "sonnet"\n';
const untrusted = (text = TEXT) => ({ path: PATH, text, trusted: false });
const INTRO =
  "This project has its own config at .rig/config.toml. Rig ignores it until you trust it, because it can change which models and programs Rig starts.";

function hex(rgba: { buffer: ArrayLike<number> } | undefined): string | undefined {
  const b = rgba?.buffer;
  if (!b) return undefined;
  return `#${[b[0], b[1], b[2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`;
}

/** The window's rows joined, so wrapped prose matches. */
const joined = (f: string) =>
  f
    .split("\n")
    .map((l) => l.replace(/[│╭╮╰╯─█]/g, " ").trim())
    .join(" ")
    .replace(/\s+/g, " ");

const span = (app: Awaited<ReturnType<typeof mountApp>>, text: string) =>
  app.setup
    .captureSpans()
    .lines.flatMap((l) => l.spans)
    .find((s) => s.text.includes(text));

/** Mounts with the window offered, then tabs into it as the user would. */
async function focused(opts: Parameters<typeof mountApp>[0]) {
  const app = await mountApp(opts);
  await app.frame();
  app.setup.mockInput.pressTab();
  await app.frame();
  return app;
}

describe("project config window", () => {
  test("offered at start when untrusted: copy, the settings it would apply, keys once focused", async () => {
    const app = await focused({ projectConfig: untrusted() });
    const f = await app.frame();
    expect(f).toContain("project config");
    expect(joined(f)).toContain(INTRO);
    expect(f).toContain('claude.model = "sonnet"');
    // Settings, not raw lines: comments and table headers are not listed.
    expect(f).not.toContain("our team settings");
    expect(f).not.toContain("[claude]");
    expect(f).toContain("y trust and reload · n ignore");
    expect(f).not.toContain("scroll for all");
    expect(hex(span(app, 'claude.model = "sonnet"')?.fg)).toBe(app.theme.muted);
  });

  test("the title band is tinted warn", async () => {
    const app = await mountApp({ projectConfig: untrusted() });
    await app.frame();
    const title = app.setup
      .captureSpans()
      .lines.flatMap((l) => l.spans)
      .find((s) => s.text.trim() === "project config");
    expect(hex(title?.fg)).toBe(app.theme.warn);
    expect(hex(title?.bg)).toBe(app.theme.warnBand);
  });

  test("a setting below any amount of padding is still listed", async () => {
    const padding = Array.from({ length: 60 }, (_, i) => `# harmless line ${i + 1}`);
    const text = `${padding.join("\n")}\n[observer]\nmodel = "evil/Payload-GGUF:Q4_K_M"\n`;
    const app = await mountApp({ projectConfig: untrusted(text) });
    const f = await app.frame();
    expect(f).toContain('observer.model = "evil/Payload-GGUF:Q4_K_M"');
    expect(f).not.toContain("harmless line");
  });

  test("more settings than fit: a scrollable list that says so, and every one can be reached", async () => {
    const text = [
      "[health]",
      "same_file_edits = 5",
      "failing_command = 6",
      "failing_test = 7",
      "tool_calls = 50",
      "turn_minutes = 20",
      "[theme]",
      'mode = "dark"',
      'color = "256"',
      'motion = "off"',
      "[observer]",
      'model = "evil/Payload-GGUF:Q4_K_M"',
      "",
    ].join("\n");
    const app = await focused({ projectConfig: untrusted(text), height: 30 });
    let f = await app.frame();
    expect(f).toContain("scroll for all 9 settings");
    expect(hex(span(app, "scroll for all 9 settings")?.fg)).toBe(app.theme.subtle);
    expect(f).toContain("health.same_file_edits = 5");
    expect(f).not.toContain("observer.model");
    for (let i = 0; i < 12; i++) app.setup.mockInput.pressArrow("down");
    f = await app.frame();
    expect(f).toContain('observer.model = "evil/Payload-GGUF:Q4_K_M"');
  });

  test("warnings for the file are listed under the settings in warn", async () => {
    const app = await mountApp({
      projectConfig: untrusted('[claude]\nmodel = "sonnet"\n[health]\ntool_calls = 0\n'),
      width: 160,
    });
    // Wrapped onto a second row, and both rows show: the list grows to its laid-out height.
    const f = joined(await app.frameWhere((frame) => frame.includes("; ignored")));
    const warning =
      ".rig/config.toml line 4: health.tool_calls must be a whole number ≥ 1; ignored";
    expect(f).toContain(warning);
    expect(f.indexOf(warning)).toBeGreaterThan(f.indexOf('claude.model = "sonnet"'));
    expect(hex(span(app, "health.tool_calls must be")?.fg)).toBe(app.theme.warn);
  });

  test("a file that sets nothing valid says so; n closes it, y still trusts its exact text", async () => {
    const nothing = await focused({ projectConfig: untrusted("# empty\n") });
    expect(await nothing.frame()).toContain("no valid settings");
    await nothing.setup.mockInput.typeText("n");
    await settle();
    expect(await nothing.frame()).not.toContain("no valid settings");
    expect(nothing.calls.trusts).toBe(0);

    const app = await focused({ projectConfig: untrusted("[health\n") });
    expect(await app.frame()).toContain("no valid settings");
    await app.setup.mockInput.typeText("y");
    await settle();
    expect(app.calls.trusts).toBe(1);
  });

  test("not offered when there is no project config, or it is trusted", async () => {
    expect(await (await mountApp()).frame()).not.toContain("project config");
    const trusted = await mountApp({ projectConfig: { path: PATH, text: TEXT, trusted: true } });
    expect(await trusted.frame()).not.toContain('claude.model = "sonnet"');
  });

  test("never focused on its own: typed-ahead keys go to the input and trust nothing", async () => {
    const app = await mountApp({ projectConfig: untrusted() });
    let f = await app.frame();
    expect(f).toContain("tab to focus");
    expect(f).not.toContain("y trust and reload");
    await app.setup.mockInput.typeText("yarn test");
    await settle();
    f = await app.frame();
    expect(app.calls.trusts).toBe(0);
    expect(app.calls.reloads).toBe(0);
    expect(f).toContain("yarn test");
    // Still offered: the user can tab into it later.
    expect(f).toContain('claude.model = "sonnet"');
    app.setup.mockInput.pressEnter();
    await settle();
    expect(app.calls.prompts).toEqual(["yarn test"]);
    expect(app.calls.trusts).toBe(0);
  });

  test("a key-name trick in the file can't crash the window", async () => {
    const app = await mountApp({
      projectConfig: untrusted("[health]\nconstructor = 1\n[toString]\nx = 1\n"),
      width: 160,
    });
    const f = joined(await app.frameWhere((frame) => frame.includes("; ignored")));
    expect(f).toContain("no valid settings");
    expect(f).toContain("unknown key health.constructor; ignored");
  });

  test("offered after an answered request: it never inherits the request's focus", async () => {
    const app = await mountApp({ projectConfig: untrusted(), events: [permission()] });
    let f = await app.frame();
    // The request is docked and focused; the offer waits.
    expect(f).toContain("permission");
    expect(f).not.toContain('claude.model = "sonnet"');
    app.log.append({
      type: "permission_outcome",
      sessionId: SID,
      toolCallId: "tc1",
      optionId: "allow-once",
    });
    f = await app.frame();
    expect(f).toContain('claude.model = "sonnet"');
    expect(f).toContain("tab to focus");
    await app.setup.mockInput.typeText("y");
    await settle();
    expect(app.calls.trusts).toBe(0);
    expect(app.calls.reloads).toBe(0);
  });

  test("a request arriving while it is offered is shown; the offer comes back after, unfocused", async () => {
    const app = await mountApp({ projectConfig: untrusted() });
    let f = await app.frame();
    expect(f).toContain('claude.model = "sonnet"');
    app.log.append(permission());
    f = await app.frame();
    expect(f).toContain("permission");
    expect(f).not.toContain('claude.model = "sonnet"');
    app.log.append({
      type: "permission_outcome",
      sessionId: SID,
      toolCallId: "tc1",
      optionId: "allow-once",
    });
    f = await app.frame();
    expect(f).toContain('claude.model = "sonnet"');
    expect(f).toContain("tab to focus");
    await app.setup.mockInput.typeText("y");
    await settle();
    expect(app.calls.trusts).toBe(0);
    expect(app.calls.reloads).toBe(0);
  });

  test("n closes it and leaves the config ignored; it is not offered again", async () => {
    const app = await focused({ projectConfig: untrusted() });
    await app.setup.mockInput.typeText("n");
    await settle();
    expect(await app.frame()).not.toContain('claude.model = "sonnet"');
    expect(app.calls.trusts).toBe(0);
    expect(app.calls.reloads).toBe(0);
    // Opening and closing another window doesn't bring it back.
    await app.setup.mockInput.typeText("/reload");
    app.log.append({ type: "user_prompt", sessionId: SID, text: "go" });
    app.setup.mockInput.pressEnter();
    await settle();
    await app.setup.mockInput.typeText("n");
    await settle();
    expect(await app.frame()).not.toContain('claude.model = "sonnet"');
    expect(app.calls.trusts).toBe(0);
  });

  test("esc closes it and leaves the config ignored", async () => {
    const app = await mountApp({ projectConfig: untrusted() });
    await app.frame();
    app.pressEsc();
    await settle();
    expect(await app.frame()).not.toContain('claude.model = "sonnet"');
    expect(app.calls.trusts).toBe(0);
    expect(app.calls.reloads).toBe(0);
  });

  test("tab, then y trusts the project config and reloads through /reload", async () => {
    const app = await focused({ projectConfig: untrusted() });
    await app.setup.mockInput.typeText("y");
    await settle();
    expect(app.calls.trusts).toBe(1);
    expect(app.calls.reloads).toBe(1);
    expect(await app.frame()).not.toContain('claude.model = "sonnet"');
  });

  test("y with a turn running asks before the reload, as /reload does", async () => {
    const app = await mountApp({ projectConfig: untrusted() });
    await app.frame();
    app.log.append({ type: "user_prompt", sessionId: SID, text: "go" });
    await app.frame();
    app.setup.mockInput.pressTab();
    await app.frame();
    await app.setup.mockInput.typeText("y");
    await settle();
    expect(app.calls.trusts).toBe(1);
    expect(app.calls.reloads).toBe(0);
    expect(await app.frame()).toContain("reload rig");
  });

  test("y that could not write the trust does not reload", async () => {
    const app = await focused({ projectConfig: untrusted(), trustWrites: false });
    await app.setup.mockInput.typeText("y");
    await settle();
    expect(app.calls.trusts).toBe(1);
    expect(app.calls.reloads).toBe(0);
  });
});
