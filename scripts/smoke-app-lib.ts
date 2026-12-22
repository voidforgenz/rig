/** Running a built app away from the developer's own Rig, for smoke-app.ts and smoke-update.ts. */
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";

export const READY = "Ask Claude, or type / for commands";
export const START_MS = 60_000;

/** An environment whose home, Rig home and `claude` are in `tmp`. Makes `tmp/work` to run in. */
export function smokeEnv(tmp: string): Record<string, string | undefined> {
  const bin = join(tmp, "bin");
  const work = join(tmp, "work");
  for (const dir of [bin, work]) mkdirSync(dir, { recursive: true });
  if (process.platform !== "win32") {
    writeFileSync(join(bin, "claude"), '#!/bin/sh\necho "99.0.0 (Claude Code)"\n');
    chmodSync(join(bin, "claude"), 0o755);
  }
  const env: Record<string, string | undefined> = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^(RIG_|CLAUDE|ANTHROPIC|TMUX)/.test(name)) delete env[name];
  }
  return {
    ...env,
    HOME: tmp,
    RIG_HOME: join(tmp, "rig"),
    PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    HTTPS_PROXY: "http://127.0.0.1:9",
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
  };
}

const [ESC, BEL] = ["\x1b", "\x07"];
/** One whole terminal sequence: `ESC [ ... H` and the like, a title or other string, or a short one. */
const SEQUENCE = new RegExp(
  `^${ESC}(?:\\[([0-?]*)[ -/]*([@-~])|[\\]P_^X][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)|[^[\\]P_^X])`,
);

/**
 * What a terminal would show. Rig sends only the cells that changed, so text seldom arrives whole.
 * It knows cursor moves and plain text, which is all OpenTUI draws with.
 */
export function createScreen(cols: number, rows: number) {
  const cells = Array.from({ length: rows }, () => Array<string>(cols).fill(" "));
  let [row, col] = [0, 0];
  let rest = "";
  return {
    write(data: string) {
      const text = rest + data;
      let at = 0;
      while (at < text.length) {
        if (text[at] === "\x1b") {
          const match = SEQUENCE.exec(text.slice(at));
          if (!match) break; // the rest is still to come
          if (match[2] === "H") {
            const [r, c] = (match[1] ?? "").split(";").map(Number);
            row = (r || 1) - 1;
            col = (c || 1) - 1;
          }
          at += match[0].length;
          continue;
        }
        const char = String.fromCodePoint(text.codePointAt(at) ?? 32);
        at += char.length;
        const line = cells[row];
        if (char < " " || !line || col >= cols) continue;
        line[col] = char;
        col += Math.max(1, Bun.stringWidth(char));
      }
      rest = text.slice(at);
    },
    text: () => cells.map((line) => line.join("").trimEnd()).join("\n"),
  };
}

/** For something Rig does once it is up. */
const SHOW_MS = 20_000;

/** Rig in a pseudo-terminal. Not on Windows. */
export function openRig(app: string, env: Record<string, string | undefined>, cwd: string) {
  const [cols, rows] = [140, 45];
  const screen = createScreen(cols, rows);
  const decoder = new TextDecoder();
  const proc = Bun.spawn([app], {
    cwd,
    env,
    terminal: {
      cols,
      rows,
      data: (_t, data) => screen.write(decoder.decode(data, { stream: true })),
    },
  });
  return {
    /** The screen as it is now. */
    shown: screen.text,
    /** Waits for `text`; false when it doesn't come. */
    async shows(text: string, ms = SHOW_MS): Promise<boolean> {
      const end = Date.now() + ms;
      while (!screen.text().includes(text) && Date.now() < end) await Bun.sleep(50);
      return screen.text().includes(text);
    },
    type: (text: string) => proc.terminal?.write(text),
    /** Presses ctrl+c twice; the exit code. */
    async quit(): Promise<number | string> {
      for (let i = 0; i < 2; i++) {
        proc.terminal?.write("\x03");
        await Bun.sleep(500);
      }
      return Promise.race([proc.exited, Bun.sleep(15_000).then(() => "still running")]);
    },
    kill: () => proc.kill(),
  };
}
