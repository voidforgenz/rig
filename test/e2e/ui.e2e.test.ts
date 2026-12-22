import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nearest256 } from "../../src/ui/theme/theme.ts";
import { EXIT_MARK, RigPane } from "./tmux.ts";

const panes: RigPane[] = [];
afterEach(() => {
  for (const pane of panes.splice(0)) pane.kill();
});

/** A Rig home whose saved layout has these sections collapsed (a first launch collapses four). */
function homeWithCollapsed(collapsed: string[]): Record<string, string> {
  const home = mkdtempSync(join(tmpdir(), "rig-e2e-home-"));
  writeFileSync(join(home, "layout.json"), JSON.stringify({ panelWidth: 58, collapsed }));
  return { RIG_HOME: home };
}

function start(opts: Parameters<typeof RigPane.start>[0] = {}): RigPane {
  const pane = RigPane.start(opts);
  panes.push(pane);
  return pane;
}

const ready = (s: string) =>
  s.includes("Ask Claude, or type / for commands") && !s.includes("starting");

/** The input holds both lines, the second on its own row under the first's text. */
const twoLines = (s: string) => /›\s+first line[\s\S]*\n\s+second line/.test(s);

describe("images in tmux", () => {
  test("a dropped screenshot path attaches, sends, and shows as a chip", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rig-e2e-shot-"));
    const file = join(dir, "shot one.png");
    writeFileSync(
      file,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
        "base64",
      ),
    );
    const pane = start({ cols: 120, rows: 40 });
    await pane.waitFor(ready);
    pane.paste(file.replaceAll(" ", "\\ "));
    await pane.waitFor((s) => s.includes("IMAGES") && s.includes("shot one.png"));
    // The file is read on drop: deleting it now must not matter.
    rmSync(dir, { recursive: true, force: true });
    pane.type("what is this");
    pane.keys("Enter");
    const screen = await pane.waitFor((s) => s.includes("▣ shot one.png · 1×1"));
    expect(screen).not.toContain("IMAGES");
    expect(screen).toContain("│  what is this");
  }, 30_000);

  test("a macOS screenshot drop, split across reads, with a narrow no-break space", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rig-e2e-shot-"));
    const name = "Screenshot 2026-11-10 at 5.47.37 PM.png";
    const file = join(dir, name);
    writeFileSync(
      file,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
        "base64",
      ),
    );
    const pane = start({ cols: 120, rows: 40 });
    await pane.waitFor(ready);
    // As a terminal sends it: the escaped path in two reads, U+202F left unescaped.
    const escaped = file.replaceAll(" ", "\\ ");
    const cut = escaped.indexOf("Screenshot");
    pane.type(`\x1b[200~${escaped.slice(0, cut)}`);
    await Bun.sleep(30);
    pane.type(`${escaped.slice(cut)}\x1b[201~`);
    await pane.waitFor((s) => s.includes("IMAGES") && s.includes("Screenshot"));
    rmSync(dir, { recursive: true, force: true });
  }, 30_000);
});

describe("rig in tmux", () => {
  test("wide layout shows the panel; narrow collapses to a strip that ctrl+p opens", async () => {
    const pane = start({ cols: 120, rows: 40 });
    await pane.waitFor((s) => ready(s) && s.includes("health"));

    pane.resize(100, 30);
    await pane.waitFor((s) => s.includes("ctrl+p panel") && !s.includes("changes"));
    pane.keys("C-p");
    await pane.waitFor((s) => s.includes("changes") && s.includes("ctrl+p hide"));

    pane.resize(70, 20);
    await pane.waitFor((s) => s.includes("Rig needs at least 80×24"));
    pane.resize(120, 40);
    await pane.waitFor(ready);
  }, 30_000);

  test("after a turn the observer's overview shows in the sidebar", async () => {
    const pane = start({
      cols: 140,
      rows: 40,
      env: homeWithCollapsed(["assumptions", "notes", "health"]),
    });
    await pane.waitFor(ready);
    pane.type("say hi");
    pane.keys("Enter");
    // The fake observer answers once the tab is quiet for 5 s.
    const screen = await pane.waitFor((s) => s.includes("answering a short"), {
      timeoutMs: 15_000,
    });
    expect(screen).toMatch(/observer [ ╱]+\S+ · \d+s/);
  }, 30_000);

  test("dragging over text sends it as OSC 52, wrapped for tmux passthrough", async () => {
    const pane = start();
    await pane.waitFor(ready);
    const output = pane.record();
    const phrase = `copy${randomUUID().slice(0, 8)}`;
    pane.type(phrase);
    pane.keys("Enter");
    // The input echoes the phrase too; the placeholder coming back means it moved to the transcript.
    const lines = (await pane.waitFor((s) => s.includes(`│  ${phrase}`) && ready(s))).split("\n");
    const y = lines.findIndex((l) => l.includes(`│  ${phrase}`));
    const x = (lines[y] as string).indexOf(phrase);
    pane.drag(x, x + phrase.length - 1, y);
    const sequence = `\x1bPtmux;\x1b\x1b]52;c;${btoa(phrase)}`;
    const deadline = Date.now() + 5_000;
    while (!(await output()).includes(sequence) && Date.now() < deadline) await Bun.sleep(20);
    expect(await output()).toContain(sequence);
  }, 30_000);

  test("the wheel scrolls the panel on a short terminal", async () => {
    const pane = start({
      cols: 120,
      rows: 24,
      env: { ...homeWithCollapsed([]), RIG_E2E_SCENARIO: "subagents" },
    });
    await pane.waitFor(ready);
    // A turn with a subagent opens sections, so the last one no longer fits.
    pane.type("go");
    pane.keys("Enter");
    const shown = await pane.waitFor((s) => s.includes("1 done") && s.includes("earlier"));
    expect(shown).not.toContain("notes");
    const lines = shown.split("\n");
    const y = lines.findIndex((l) => l.includes("earlier"));
    pane.wheelDown((lines[y] as string).indexOf("earlier"), y, 40);
    await pane.waitFor((s) => s.includes("notes"));
  }, 30_000);

  test("dragging the panel edge changes its width and saves it", async () => {
    // 180 columns: the ticker takes 26, so the panel still has room to show its saved 58 and grow.
    const pane = start({ cols: 180, rows: 40, env: homeWithCollapsed([]) });
    const lines = (await pane.waitFor((s) => ready(s) && s.includes("changes"))).split("\n");
    const y = lines.findIndex((l) => l.includes("changes"));
    const bandX = (lines[y] as string).indexOf("changes");
    pane.drag(180 - 58, 180 - 68, y);
    await pane.waitFor((s) => (s.split("\n")[y] ?? "").indexOf("changes") === bandX - 10);
    const saved = JSON.parse(readFileSync(join(pane.home, "layout.json"), "utf8"));
    expect(saved.panelWidth).toBe(68);
  }, 30_000);

  test("a reply's Your move block shows in the tray", async () => {
    const pane = start({ env: { RIG_E2E_SCENARIO: "your-move" } });
    await pane.waitFor(ready);
    pane.type("go");
    pane.keys("Enter");
    const screen = await pane.waitFor(
      (s) => /›\s+your move/.test(s) && s.includes("1 of 2") && s.includes("Pushed."),
    );
    expect(screen).not.toContain("Your move:");
  }, 30_000);

  test("a running tool shows a spinner and elapsed", async () => {
    const pane = start({ env: { RIG_E2E_SCENARIO: "slow-tool" } });
    await pane.waitFor(ready);
    pane.type("push it");
    pane.keys("Enter");
    await pane.waitFor((s) => /[⣾⣽⣻⢿⡿⣟⣯⣷] running git push · \d+s/.test(s));
  }, 30_000);

  test("without truecolor every colour is an xterm-256 entry", async () => {
    const pane = start({ env: { RIG_COLOR: "256" } });
    const screen = await pane.waitFor(ready, { escapes: true });
    const colours = [...screen.matchAll(SGR)].flatMap((m) => sgrColours(m[0]));
    expect(colours.length).toBeGreaterThan(0);
    for (const hex of colours)
      expect({ hex, snapped: nearest256(hex) }).toEqual({ hex, snapped: hex });
  }, 30_000);

  test("shift+enter adds a newline; enter sends the prompt", async () => {
    const pane = start();
    await pane.waitFor(ready);
    pane.type("first line");
    pane.keys("S-Enter");
    pane.type("second line");
    await pane.waitFor(twoLines);
    pane.keys("Enter");
    await pane.waitFor((s) => s.includes("│  first line") && s.includes("Ask Claude"));
  }, 30_000);

  test("ESC+Enter (a terminal's shift+enter mapping) adds a newline", async () => {
    const pane = start();
    await pane.waitFor(ready);
    pane.type("first line");
    pane.keys("Escape", "Enter");
    pane.type("second line");
    await pane.waitFor(twoLines);
  }, 30_000);

  test("ctrl+j still adds a newline where shift+enter can't be told apart", async () => {
    const pane = start();
    await pane.waitFor(ready);
    pane.type("first line");
    pane.keys("C-j");
    pane.type("second line");
    await pane.waitFor(twoLines);
  }, 30_000);

  test("a permission takes focus from an empty input; tab switches; a key answers", async () => {
    const pane = start({ env: { RIG_E2E_SCENARIO: "plan-and-permissions" } });
    await pane.waitFor(ready);
    pane.type("rename it");
    pane.keys("Enter");
    await pane.waitFor((s) => s.includes("permission") && s.includes("esc back"));
    pane.keys("Tab");
    await pane.waitFor((s) => s.includes("tab to answer"));
    pane.keys("Tab");
    await pane.waitFor((s) => s.includes("esc back"));
    pane.type("a");
    await pane.waitFor((s) => s.includes("plan") || s.includes("✓"));
  }, 30_000);

  test("starts from any directory, not just the repo (no bunfig preload there)", async () => {
    const pane = start({ cwd: mkdtempSync(join(tmpdir(), "rig-e2e-anywhere-")) });
    await pane.waitFor(ready);
  }, 30_000);

  test("ctrl+c twice exits and gives the terminal back", async () => {
    const pane = start();
    await pane.waitFor(ready);
    pane.keys("C-c");
    await pane.waitFor((s) => s.includes("ctrl+c again to quit"));
    pane.keys("C-c");
    await pane.waitFor((s) => s.includes(`${EXIT_MARK}0`));
    expect(pane.info("#{alternate_on} #{mouse_any_flag} #{cursor_flag}")).toBe("0 0 1");
  }, 30_000);

  test("SIGHUP (closing the pane) leaves no adapter process behind", async () => {
    const tag = randomUUID();
    const pane = start({ env: { RIG_E2E_SCENARIO: "stdio", RIG_E2E_TAG: tag } });
    await pane.waitFor(ready);
    expect(pgrep(tag).length).toBe(1);
    pane.kill();
    const deadline = Date.now() + 10_000;
    while (pgrep(tag).length > 0 && Date.now() < deadline) await Bun.sleep(50);
    expect(pgrep(tag)).toEqual([]);
  }, 30_000);
});

const SGR = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*m`, "g");

function pgrep(tag: string): string[] {
  const out = Bun.spawnSync(["pgrep", "-f", "--", `--e2e-tag=${tag}`])
    .stdout.toString()
    .trim();
  return out ? out.split("\n") : [];
}

/** Colours named in one SGR sequence, as hex: 38/48;2;r;g;b or 38/48;5;n. */
function sgrColours(sgr: string): string[] {
  const params = sgr.slice(2, -1).split(";").map(Number);
  const out: string[] = [];
  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    if ((p === 38 || p === 48) && params[i + 1] === 2) {
      out.push(hex(params[i + 2] ?? 0, params[i + 3] ?? 0, params[i + 4] ?? 0));
      i += 4;
    } else if ((p === 38 || p === 48) && params[i + 1] === 5) {
      out.push(xterm(params[i + 2] ?? 0));
      i += 2;
    }
  }
  return out;
}

function hex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

function xterm(n: number): string {
  if (n >= 232) {
    const v = 8 + (n - 232) * 10;
    return hex(v, v, v);
  }
  if (n >= 16) {
    const cube = [0, 95, 135, 175, 215, 255];
    const i = n - 16;
    return hex(cube[Math.floor(i / 36)] ?? 0, cube[Math.floor(i / 6) % 6] ?? 0, cube[i % 6] ?? 0);
  }
  return nearest256("#808080"); // system colours are terminal-defined; Rig never emits them
}
