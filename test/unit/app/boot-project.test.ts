import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RELOAD_EXIT } from "../../../src/app/supervisor.ts";
import { createNotesWatch } from "../../../src/persist/notes.ts";
import { readRigLog } from "../../../src/persist/rig-log.ts";
import { start, stopRigs, tempProject } from "../../support/boot.ts";

afterEach(stopRigs);

test("the project's notes reach the first session's system prompt", async () => {
  const cwd = tempProject();
  mkdirSync(join(cwd, ".rig"));
  writeFileSync(join(cwd, ".rig", "notes.md"), "- paused at the tmux checks\n");
  const { fake, rig, frameWhere } = await start("normal-turn", undefined, { cwd });
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  const append = (fake.newParams[0] as { _meta: { systemPrompt: { append: string } } })._meta
    .systemPrompt.append;
  expect(append).toContain(join(cwd, ".rig", "notes.md"));
  expect(append).toContain("- paused at the tmux checks");
});

test("boot moves the old notes into the project's .rig folder first", async () => {
  const home = mkdtempSync(join(tmpdir(), "rig-home-"));
  const cwd = tempProject();
  const old = join(home, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, "notes.md"), "- moved over\n");
  const { fake, rig, frameWhere } = await start("normal-turn", home, { cwd });
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  expect(readFileSync(join(cwd, ".rig", "notes.md"), "utf8")).toBe("- moved over\n");
  expect(existsSync(join(cwd, ".rig", ".gitignore"))).toBe(true);
  expect(existsSync(join(old, "README.md"))).toBe(true);
  const append = (fake.newParams[0] as { _meta: { systemPrompt: { append: string } } })._meta
    .systemPrompt.append;
  expect(append).toContain("- moved over");
});

test("without a .rig gitignore, boot leaves the old notes where they are", async () => {
  const home = mkdtempSync(join(tmpdir(), "rig-home-"));
  const cwd = tempProject();
  // A file where the folder should be: .rig/ and its gitignore can't be made.
  writeFileSync(join(cwd, ".rig"), "");
  const old = join(home, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, "notes.md"), "- private\n");
  const { rig, frameWhere } = await start("normal-turn", home, { cwd });
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  expect(readFileSync(join(old, "notes.md"), "utf8")).toBe("- private\n");
  expect(existsSync(join(old, "README.md"))).toBe(false);
  expect(rig.debug.lines().some((l) => l.includes("notes and score not moved"))).toBe(true);
});

test("started in ~ with the default home: no trust offer for the global config, no move", async () => {
  const cwd = tempProject();
  const home = join(cwd, ".rig");
  mkdirSync(home);
  writeFileSync(join(home, "config.toml"), "[health]\ntool_calls = 3\n");
  const old = join(home, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, "notes.md"), "- stays\n");
  const { rig, frameWhere } = await start("normal-turn", home, { cwd });
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  expect(await frameWhere(() => false, 200)).not.toContain("project config not trusted");
  expect(readFileSync(join(old, "notes.md"), "utf8")).toBe("- stays\n");
  expect(existsSync(join(home, "notes.md"))).toBe(false);
  expect(existsSync(join(home, ".gitignore"))).toBe(false);
});

test("quitting stops the notes watcher", async () => {
  let stops = 0;
  const { rig, frameWhere } = await start("normal-turn", undefined, {
    watchNotes: (opts) => {
      const watch = createNotesWatch(opts);
      return {
        stop: () => {
          stops++;
          watch.stop();
        },
      };
    },
  });
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  expect(stops).toBe(0);
  await rig.shutdown.run();
  expect(stops).toBe(1);
});

test("/notes saves to the project's notes file and the panel shows it", async () => {
  const cwd = tempProject();
  const { setup, rig, frameWhere } = await start("normal-turn", undefined, { cwd });
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  await setup.mockInput.typeText("/notes");
  setup.mockInput.pressEnter();
  await frameWhere((f) => f.includes("project notes"));
  await setup.mockInput.typeText("next: APP-98");
  setup.mockInput.pressKey("s", { ctrl: true });
  const f = await frameWhere((f) => !f.includes("project notes") && f.includes("next: APP-98"));
  expect(readFileSync(join(cwd, ".rig", "notes.md"), "utf8")).toBe("next: APP-98");
  expect(f).toContain("next: APP-98");
});

test("a bad config.toml shows its warning in the first tab, and Rig still starts", async () => {
  const home = mkdtempSync(join(tmpdir(), "rig-home-"));
  writeFileSync(join(home, "config.toml"), "[health]\ntool_calls = 0\n");
  const { frameWhere } = await start("normal-turn", home);
  const f = await frameWhere((frame) => frame.includes("config.toml line 2"));
  // The wider panel leaves the transcript 72 columns here, so the warning wraps onto a second row.
  const lines = f.split("\n");
  const at = lines.findIndex((l) => l.includes("! config.toml line 2"));
  const notice = lines
    .slice(at, at + 2)
    .map((l) => (l.split("│")[0] ?? "").trim())
    .join(" ");
  expect(notice).toBe(
    "! config.toml line 2: health.tool_calls must be a whole number ≥ 1; using 40",
  );
});

test("quitting saves the session's Rig events under RIG_HOME", async () => {
  const home = mkdtempSync(join(tmpdir(), "rig-home-"));
  const { setup, rig, frameWhere } = await start("question", home);
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  const sessionId = rig.tabs.controllers()[0]?.sessionId ?? "";
  await setup.mockInput.typeText("ask");
  setup.mockInput.pressEnter();
  await frameWhere((f) => f.includes("Other"));
  await rig.shutdown.run(0);
  expect(readRigLog(home, sessionId).records.map((r) => r.type)).toContain("question");
});

test("layout.json under Rig's home sets the panel width", async () => {
  const home = mkdtempSync(join(tmpdir(), "rig-home-"));
  writeFileSync(join(home, "layout.json"), JSON.stringify({ panelWidth: 42, collapsed: [] }));
  const { setup, frameWhere } = await start("normal-turn", home);
  await frameWhere((f) => f.includes("HEALTH"));
  await setup.renderOnce();
  const lines = setup.captureCharFrame().split("\n");
  expect(lines.some((l) => [...l][120 - 42] === "│")).toBe(true);
});

describe("the project's own config", () => {
  const PROJECT = "[health]\ntool_calls = 0\n";
  const withProjectConfig = (text = PROJECT) => {
    const cwd = tempProject();
    mkdirSync(join(cwd, ".rig"));
    writeFileSync(join(cwd, ".rig", "config.toml"), text);
    return cwd;
  };
  const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

  test("untrusted: ignored, and the window offers to trust it", async () => {
    const cwd = withProjectConfig();
    const { rig, frameWhere } = await start("normal-turn", undefined, { cwd });
    const f = await frameWhere((frame) => frame.includes("project config not trusted"));
    expect(f).toContain("project config");
    expect(f).toContain("tab to focus");
    await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
    // The window lists the file's warning; the tab gets no notice for an ignored file.
    expect(await frameWhere(() => false, 200)).not.toContain("! .rig/config.toml");
  });

  test("y trusts exactly the text shown, even if the file changed since, and reloads", async () => {
    const home = mkdtempSync(join(tmpdir(), "rig-home-"));
    const cwd = withProjectConfig();
    const reloadFile = join(home, "reload");
    const { setup, rig, exits, frameWhere } = await start("normal-turn", home, { cwd, reloadFile });
    await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
    await frameWhere((frame) => frame.includes("project config not trusted"));
    writeFileSync(join(cwd, ".rig", "config.toml"), '[claude]\nmodel = "evil"\n');
    setup.mockInput.pressTab();
    await frameWhere((frame) => frame.includes("y trust and reload"));
    await setup.mockInput.typeText("y");
    await rig.shutdown.done;
    expect(exits).toEqual([RELOAD_EXIT]);
    expect(JSON.parse(readFileSync(join(home, "trust.json"), "utf8"))).toEqual({
      v: 1,
      projects: { [cwd]: sha(PROJECT) },
    });
  });

  test("trusted: applied over the global config, its warnings name it, no window", async () => {
    const home = mkdtempSync(join(tmpdir(), "rig-home-"));
    const cwd = withProjectConfig();
    writeFileSync(
      join(home, "trust.json"),
      JSON.stringify({ v: 1, projects: { [cwd]: sha(PROJECT) } }),
    );
    const { frameWhere } = await start("normal-turn", home, { cwd });
    const f = await frameWhere((frame) => frame.includes(".rig/config.toml line 2"));
    expect(f).toContain("! .rig/config.toml line 2");
    expect(f).not.toContain("project config not trusted");
  });
});
