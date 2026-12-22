/**
 * Rig's own debug log. While the renderer is up, console output would print over the TUI (the ACP
 * SDK calls console.error on bad messages, as seen in testing), so console calls are routed here:
 * an in-memory tail, plus a file only when RIG_DEBUG=1 (same rule as adapter stderr).
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { formatWithOptions } from "node:util";

export interface DebugLog {
  write(level: string, message: string): void;
  lines(): readonly string[];
}

const DEFAULT_MAX = 500;

export function createDebugLog(
  opts: { max?: number; filePath?: string; now?: () => number } = {},
): DebugLog {
  const max = opts.max ?? DEFAULT_MAX;
  const now = opts.now ?? Date.now;
  const tail: string[] = [];
  if (opts.filePath) mkdirSync(dirname(opts.filePath), { recursive: true });

  return {
    write(level, message) {
      const line = `${new Date(now()).toISOString()} ${level} ${message}`;
      tail.push(line);
      if (tail.length > max) tail.splice(0, tail.length - max);
      if (opts.filePath) {
        try {
          appendFileSync(opts.filePath, `${line}\n`);
        } catch {
          // A full disk must not break the UI; the in-memory tail still has the line.
        }
      }
    },
    lines: () => tail,
  };
}

const LEVELS = ["log", "info", "warn", "error", "debug"] as const;

/** Sends console output to `log`; returns a function that puts the console back. */
export function routeConsole(log: DebugLog, target: Console = console): () => void {
  const saved = LEVELS.map((level) => [level, target[level]] as const);
  for (const level of LEVELS) {
    target[level] = (...args: unknown[]) =>
      log.write(level, formatWithOptions({ colors: false }, ...args));
  }
  return () => {
    for (const [level, fn] of saved) target[level] = fn;
  };
}
