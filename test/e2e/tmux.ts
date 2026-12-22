/**
 * Drives Rig in a real tmux pane on a private server (`tmux -L rig-e2e`, no user config), so
 * tests never touch the user's sessions. Everything waits by polling the pane, never by sleeping a
 * fixed time.
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SOCKET = "rig-e2e";
const ENTRY = join(import.meta.dir, "rig-fake.ts");
const POLL_MS = 20;
export const EXIT_MARK = "RIG_EXITED=";

function tmux(...args: string[]): string {
  const result = Bun.spawnSync(["tmux", "-L", SOCKET, "-f", "/dev/null", ...args]);
  if (result.exitCode !== 0) {
    throw new Error(`tmux ${args.join(" ")}: ${result.stderr.toString().trim()}`);
  }
  return result.stdout.toString();
}

export interface PaneOptions {
  cols?: number;
  rows?: number;
  env?: Record<string, string>;
  /**
   * Where Rig starts; defaults to a fresh temp folder outside git, so a run never reads or writes
   * a real project's `.rig/` (notes, score).
   */
  cwd?: string;
  /** The script to run; the fake-agent Rig (`rig-fake.ts`) by default. */
  entry?: string;
}

export class RigPane {
  readonly name = `rig-${randomUUID().slice(0, 8)}`;
  /** RIG_HOME for this run: a temp dir unless the test passes its own, never `~/.rig`. */
  home = "";
  /** Where this run started (`PaneOptions.cwd` or its temp default). */
  cwd = "";

  static start(opts: PaneOptions = {}): RigPane {
    const pane = new RigPane();
    const env = {
      COLORTERM: "truecolor",
      RIG_HOME: mkdtempSync(join(tmpdir(), "rig-e2e-home-")),
      // An empty one, so the developer's own skills and plugins never show in a test.
      CLAUDE_CONFIG_DIR: mkdtempSync(join(tmpdir(), "rig-e2e-claude-")),
      ...opts.env,
    };
    pane.home = env.RIG_HOME;
    pane.cwd = opts.cwd ?? realpathSync(mkdtempSync(join(tmpdir(), "rig-e2e-project-")));
    const vars = Object.entries(env).map(([k, v]) => `${k}=${shellQuote(v)}`);
    // The pane outlives Rig so tests can read its terminal state (a dead pane resets the cursor
    // flag) and see the exit code.
    const rig = [
      "env",
      ...vars,
      shellQuote(process.execPath),
      shellQuote(opts.entry ?? ENTRY),
    ].join(" ");
    const command = `${rig}; echo "${EXIT_MARK}$?"; sleep 600`;
    tmux(
      "new-session",
      "-d",
      "-s",
      pane.name,
      "-x",
      String(opts.cols ?? 120),
      "-y",
      String(opts.rows ?? 40),
      "-c",
      pane.cwd,
      command,
    );
    tmux("set-option", "-s", "escape-time", "10");
    // What Shift+Enter needs (README): tmux forwards modified keys as CSI u.
    tmux("set-option", "-s", "extended-keys", "on");
    tmux("set-option", "-s", "extended-keys-format", "csi-u");
    tmux("set-option", "-g", "default-terminal", "tmux-256color");
    return pane;
  }

  /** Pane text; with `escapes`, SGR colour sequences are kept. */
  capture(escapes = false): string {
    return tmux("capture-pane", "-p", ...(escapes ? ["-e"] : []), "-t", this.name);
  }

  /** Literal text, typed. */
  type(text: string): void {
    tmux("send-keys", "-t", this.name, "-l", text);
  }

  /** A bracketed paste, as a terminal sends a dropped file's path. */
  paste(text: string): void {
    const buffer = `${this.name}-paste`;
    tmux("set-buffer", "-b", buffer, text);
    tmux("paste-buffer", "-p", "-d", "-b", buffer, "-t", this.name);
  }

  /** tmux key names: Enter, Tab, Escape, C-j, C-c, C-p, ... */
  keys(...names: string[]): void {
    tmux("send-keys", "-t", this.name, ...names);
  }

  /** A left-button drag along one row, as SGR mouse reports (columns are 0-based here). */
  drag(fromX: number, toX: number, y: number): void {
    const report = (button: number, x: number, end: string) =>
      `\x1b[<${button};${x + 1};${y + 1}${end}`;
    this.type(report(0, fromX, "M") + report(32, toX, "M") + report(0, toX, "m"));
  }

  /** Wheel-down SGR mouse reports at one cell (0-based). */
  wheelDown(x: number, y: number, times: number): void {
    this.type(`\x1b[<65;${x + 1};${y + 1}M`.repeat(times));
  }

  /** Starts saving what Rig writes to the pane; returns a reader for the raw bytes so far. */
  record(): () => Promise<string> {
    const file = join(mkdtempSync(join(tmpdir(), "rig-e2e-out-")), "pane.bin");
    tmux("pipe-pane", "-O", "-t", this.name, `cat > ${shellQuote(file)}`);
    return () => Bun.file(file).text();
  }

  resize(cols: number, rows: number): void {
    tmux("resize-window", "-t", this.name, "-x", String(cols), "-y", String(rows));
  }

  /** tmux format variables for the pane, e.g. `#{pane_dead}`. */
  info(format: string): string {
    return tmux("display-message", "-p", "-t", this.name, format).trim();
  }

  async waitFor(
    predicate: (screen: string) => boolean,
    { timeoutMs = 10_000, escapes = false } = {},
  ): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    let screen = "";
    while (Date.now() < deadline) {
      screen = this.capture(escapes);
      if (predicate(screen)) return screen;
      await Bun.sleep(POLL_MS);
    }
    throw new Error(`timed out after ${timeoutMs}ms; last screen:\n${screen}`);
  }

  /** Closes the session; tmux sends SIGHUP to the pane's process. */
  kill(): void {
    try {
      tmux("kill-session", "-t", this.name);
    } catch {
      // already gone
    }
  }
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
