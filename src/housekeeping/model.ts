/**
 * One question to Claude Haiku through the user's own Claude Code, so it uses their plan or key. The
 * call gets no tools, MCP servers, hooks, plugins or CLAUDE.md, and its session is not saved. Flags:
 * https://code.claude.com/docs/en/cli-reference
 */
import { killTree, spawnOptions } from "../platform/kill.ts";

export interface Question {
  system: string;
  prompt: string;
  /** Claude Code stops the call when its own estimate reaches this. */
  maxUsd: number;
  signal: AbortSignal;
}
export interface Reply {
  text: string;
  usd: number;
}
export type Ask = (question: Question) => Promise<Reply>;

/** A failed call that still said what it cost. */
export class CallFailed extends Error {
  constructor(
    message: string,
    readonly usd?: number,
  ) {
    super(message);
  }
}

const TIMEOUT_MS = 3 * 60_000;
const GRACE_MS = 1_000;

export function askClaude(opts: {
  /** The claude executable. */
  path: string;
  env: Record<string, string | undefined>;
  /** An empty folder of Rig's own, so no project's files or settings apply. */
  cwd: string;
  timeoutMs?: number;
}): Ask {
  return async ({ system, prompt, maxUsd, signal }) => {
    signal.throwIfAborted();
    const args = ["-p", "--model", "haiku", "--output-format", "json", "--safe-mode"];
    args.push("--tools", "", "--strict-mcp-config", "--no-session-persistence");
    args.push("--max-budget-usd", maxUsd.toFixed(4), "--system-prompt", system);
    const start = () =>
      Bun.spawn([opts.path, ...args], {
        cwd: opts.cwd,
        env: opts.env,
        // The session's text goes over stdin: arguments are visible to every process.
        stdin: new Blob([prompt]),
        stdout: "pipe",
        stderr: "pipe",
        ...spawnOptions(),
      });
    let child: ReturnType<typeof start>;
    try {
      child = start();
    } catch (error) {
      throw new CallFailed(error instanceof Error ? error.message : String(error), 0);
    }
    let stopped: string | undefined;
    const stop = (why: string) => {
      stopped ??= why;
      void killTree({ pid: child.pid, exited: child.exited, closeStdin: () => {} }, GRACE_MS);
    };
    const onAbort = () => stop("stopped");
    signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => stop("no answer in time"), opts.timeoutMs ?? TIMEOUT_MS);
    try {
      const [out, err] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      if (stopped !== undefined) throw new CallFailed(stopped);
      return readReply(out, err, child.exitCode);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  };
}

function readReply(out: string, err: string, exitCode: number | null): Reply {
  let reply: { result?: unknown; is_error?: unknown; subtype?: unknown; total_cost_usd?: unknown };
  try {
    reply = JSON.parse(out) ?? {};
  } catch {
    const reason = err.trim().split("\n").at(-1)?.slice(0, 200);
    // It ended without an answer: a version too old for these flags, or not signed in.
    throw new CallFailed(reason || `Claude Code ended with code ${exitCode}`, 0);
  }
  const usd = typeof reply.total_cost_usd === "number" ? reply.total_cost_usd : undefined;
  if (reply.is_error || exitCode !== 0 || typeof reply.result !== "string") {
    const said = typeof reply.result === "string" ? reply.result : String(reply.subtype ?? "");
    throw new CallFailed(said.slice(0, 200) || `Claude Code ended with code ${exitCode}`, usd);
  }
  return { text: reply.result, usd: usd ?? 0 };
}
