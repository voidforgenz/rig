/**
 * The `/usage` probe. `/usage` costs no model call but leaves ~600 tokens in
 * the session's history, so it never runs in a work session: it asks the
 * home session of the window's side adapter, which lives in its own cwd so it never shows in the
 * project's /resume list, with its own event log that no tab reads.
 */

import { type Limits, parseUsageReply, USAGE_PROMPT } from "../state/usage.ts";
import { type SideAdapter, TIMED_OUT, withTimeout } from "./side-adapter.ts";

export const USAGE_TIMEOUT_MS = 15_000;

export interface UsageProbe {
  /** The account's limits, or undefined when the side session couldn't say (reported, never thrown). */
  check(): Promise<Limits | undefined>;
  /** Stops asking; later checks answer undefined. The window closes the side adapter itself. */
  close(): Promise<void>;
}

export interface UsageProbeOptions {
  /** The window's side adapter; `/usage` goes to its home session. */
  side: SideAdapter;
  /** How long a `/usage` turn may take. */
  timeoutMs?: number;
  /** Where failures go (the debug log); never a tab. */
  report?(message: string): void;
}

export function createUsageProbe(opts: UsageProbeOptions): UsageProbe {
  const { side } = opts;
  const report = opts.report ?? (() => {});
  const timeoutMs = opts.timeoutMs ?? USAGE_TIMEOUT_MS;
  let running: Promise<Limits | undefined> | undefined;
  let closed = false;

  /** One start-and-ask attempt; a failed one drops the side session. */
  const attempt = async (): Promise<Limits | undefined> => {
    const session = await side.live("usage probe");
    if (!session || closed) return undefined;
    const { home } = session;
    const heard = side.capture();
    try {
      await home.prompt(USAGE_PROMPT);
    } finally {
      heard.stop();
    }
    const failure = heard.failure();
    if (failure !== undefined) {
      report(`usage probe: ${failure}`);
      side.drop(session);
      return undefined;
    }
    const sid = home.sessionId;
    const text = heard.events
      .flatMap((e) =>
        e.type === "message_chunk" &&
        e.role === "agent" &&
        e.sessionId === sid &&
        e.parentToolUseId === undefined
          ? [e.text]
          : [],
      )
      .join("");
    const limits = parseUsageReply(text);
    if (!limits) report("usage probe: the /usage reply wasn't a usage report");
    return limits;
  };

  /** The whole ask (start and prompt) bounded by `timeoutMs`; a timeout drops the side session. */
  const ask = async (): Promise<Limits | undefined> => {
    const outcome = await withTimeout(attempt(), timeoutMs);
    if (outcome !== TIMED_OUT) return outcome;
    report(`usage probe: /usage timed out after ${Math.round(timeoutMs / 1000)}s`);
    side.drop();
    return undefined;
  };

  return {
    check() {
      if (closed) return Promise.resolve(undefined);
      running ??= ask()
        .catch((error: unknown) => {
          report(`usage probe: ${error instanceof Error ? error.message : String(error)}`);
          side.drop();
          return undefined;
        })
        .finally(() => {
          running = undefined;
        });
      return running;
    },
    async close() {
      closed = true;
    },
  };
}
