/**
 * The `/context` probe. `/context` grows the session it runs in by
 * ~18k tokens, so it never runs on a tab's session: it forks the tab's session on
 * the window's side adapter, asks the fork, and removes the fork on success, failure and timeout
 * alike. Removal is close, wait, delete: the fork's Claude Code CLI writes a last few lines to its
 * transcript as it exits, after a straight delete, and that stub shows in /resume.
 * Every fork id is also deleted once more at the next measure and at close (the sweep). Fork ids
 * are saved in Rig's home (`forks`) until the sweep confirms them gone, so a quit or /reload
 * mid-measure doesn't leave one: the next run's first measure removes them. Nothing it hears
 * reaches a tab; failures go to `report` (the debug log). Rig never touches ~/.claude itself.
 */
import type { ForkStore } from "../persist/context-forks.ts";
import { CONTEXT_PROMPT, type ContextReport, parseContextReply } from "../state/context-report.ts";
import { errorMessage } from "./controller.ts";
import {
  type Capture,
  type SideAdapter,
  type SideSession,
  TIMED_OUT,
  withTimeout,
} from "./side-adapter.ts";

/** Fork (~10 s on a cold adapter) plus `/context` (~1.5 s), with room to spare. */
export const CONTEXT_TIMEOUT_MS = 30_000;
/** How long the clean-up waits for a late fork id or a delete before it stops the side adapter. */
export const FORK_CLEANUP_TIMEOUT_MS = 5_000;
/** Between closing a fork and deleting it: the CLI's exit writes land first (2 s was enough when measured). */
export const FORK_SETTLE_MS = 2_000;
/** A swept id is let go after this many re-deletes, even if none came a settle time after the delete. */
export const MAX_SWEEPS = 3;
/** close() gives up after this, inside the window shutdown's 4 s deadline (shutdown.ts). */
export const CLOSE_BUDGET_MS = 3_000;

export interface ContextProbe {
  /** The `/context` report of `sessionId`, read from a throwaway fork; undefined on any failure (reported). */
  measure(sessionId: string, cwd: string): Promise<ContextReport | undefined>;
  /**
   * Aborts the measure in flight, cleans up its fork when the fork's id is known, and sweeps the ids
   * that are due only; bounded by CLOSE_BUDGET_MS. Later measures answer undefined.
   */
  close(): Promise<void>;
}

export interface ContextProbeOptions {
  /** The window's side adapter; the forks run there. */
  side: SideAdapter;
  /** How long one measure (start, fork, `/context`) may take. */
  timeoutMs?: number;
  /** How long the clean-up may take before the side adapter is stopped instead. */
  cleanupTimeoutMs?: number;
  /** Wait between closing and deleting a fork. */
  settleMs?: number;
  /** How long close() may take. */
  closeBudgetMs?: number;
  /** Where fork ids are saved until confirmed gone (Rig's home); none kept without it. */
  forks?: ForkStore;
  /** Tests replace the wait and the clock. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Where failures go (the debug log); never a tab. */
  report?(message: string): void;
}

const LABEL = "context probe";
const ABORTED = Symbol("aborted");

export function createContextProbe(opts: ContextProbeOptions): ContextProbe {
  const { side } = opts;
  const report = opts.report ?? (() => {});
  const timeoutMs = opts.timeoutMs ?? CONTEXT_TIMEOUT_MS;
  const cleanupTimeoutMs = opts.cleanupTimeoutMs ?? FORK_CLEANUP_TIMEOUT_MS;
  const settleMs = opts.settleMs ?? FORK_SETTLE_MS;
  const sleep = opts.sleep ?? ((ms: number) => Bun.sleep(ms));
  const now = opts.now ?? Date.now;
  const closeBudgetMs = opts.closeBudgetMs ?? CLOSE_BUDGET_MS;
  let closed = false;
  /** Fires on close(): a measure in flight stops waiting for its reply. */
  let abort = () => {};
  const aborted = new Promise<typeof ABORTED>((resolve) => {
    abort = () => resolve(ABORTED);
  });
  /** The measure in flight, clean-up included; the next one waits for it (one fork at a time). */
  let tail: Promise<unknown> = Promise.resolve();
  /** Forks made here, to delete once more: when they were last deleted, and how often swept. */
  const swept = new Map<string, { at: number; sweeps: number }>();
  /** A previous run's saved forks are removed once, on the first measure with a live adapter. */
  let leftoversDone = false;

  /** One request on a fork, bounded; a failure is reported and answers false. */
  const onFork = (session: SideSession, method: "session/close" | "session/delete", id: string) => {
    const verb = method === "session/close" ? "close" : "delete";
    const sent =
      method === "session/close"
        ? session.agent.request("session/close", { sessionId: id })
        : session.agent.request("session/delete", { sessionId: id });
    return withTimeout(
      sent.then(
        () => true,
        (error: unknown) => {
          report(`${LABEL}: couldn't ${verb} fork ${id}: ${errorMessage(error)}`);
          return false;
        },
      ),
      cleanupTimeoutMs,
    );
  };

  /**
   * Deletes every remembered fork again (a gone one is a no-op for the adapter). An id is let go
   * once a re-delete ran a settle time after its delete, or after MAX_SWEEPS tries. `dueOnly`
   * (at close) skips the ids whose delete isn't a settle time old.
   */
  const sweep = async (session: SideSession, dueOnly = false) => {
    for (const [id, entry] of [...swept]) {
      const due = now() - entry.at >= settleMs;
      if (dueOnly && !due) continue;
      const deleted = await onFork(session, "session/delete", id);
      entry.sweeps++;
      if ((deleted === true && due) || entry.sweeps >= MAX_SWEEPS) {
        swept.delete(id);
        opts.forks?.remove(id);
      }
      if (deleted === TIMED_OUT) {
        report(`${LABEL}: re-deleting fork ${id} timed out`);
        return;
      }
    }
  };

  /**
   * Removes the forks a previous run saved: close each, one settle wait, delete each; a confirmed
   * delete drops the id, a failed one keeps it for the next run. A close that hangs leaves them all.
   */
  const removeLeftovers = async (session: SideSession) => {
    leftoversDone = true;
    const ids = opts.forks?.leftovers() ?? [];
    if (ids.length === 0) return;
    for (const id of ids) {
      if ((await onFork(session, "session/close", id)) === TIMED_OUT) {
        report(`${LABEL}: closing an earlier run's fork ${id} timed out`);
        return;
      }
    }
    await sleep(settleMs);
    for (const id of ids) {
      const deleted = await onFork(session, "session/delete", id);
      if (deleted === true) opts.forks?.remove(id);
      if (deleted === TIMED_OUT) {
        report(`${LABEL}: deleting an earlier run's fork ${id} timed out`);
        return;
      }
    }
  };

  /** One sweep, fork, ask, removal. `answer` settles with the report or at the timeout; `done` once the fork is removed. */
  const run = (sessionId: string, cwd: string) => {
    let session: SideSession | undefined;
    let starting = true;
    let over = false;
    let fork: Promise<string | undefined> = Promise.resolve(undefined);
    /** The fork's id once it answered. */
    let forkId: string | undefined;
    /** The side log's events from the fork request on; stopped when the attempt or its clean-up ends. */
    let heard: Capture | undefined;

    const attempt = async (): Promise<ContextReport | undefined> => {
      session = await side.live(LABEL);
      starting = false;
      if (!session || over || closed) return undefined;
      if (!leftoversDone) await removeLeftovers(session);
      if (over) return undefined;
      await sweep(session);
      if (over) return undefined;
      const { agent } = session;
      heard = side.capture();
      const events = heard.events;
      fork = agent
        .request("session/fork", { sessionId, cwd, mcpServers: [] })
        .then((r) => r.sessionId);
      fork.catch(() => {});
      const id = await fork;
      forkId = id;
      // Saved at once: a quit from here on leaves it to the next run.
      if (id !== undefined) opts.forks?.add(id, cwd);
      if (over) return undefined;
      await agent.request("session/prompt", {
        sessionId: id,
        prompt: [{ type: "text", text: CONTEXT_PROMPT }],
      });
      if (over) return undefined;
      // The reply arrives twice, each chunk a whole report: the last one that parses wins.
      heard.stop();
      const found = events
        .flatMap((e) =>
          e.type === "message_chunk" &&
          e.role === "agent" &&
          e.sessionId === id &&
          e.parentToolUseId === undefined
            ? [parseContextReply(e.text)]
            : [],
        )
        .findLast((r) => r !== undefined);
      if (!found) report(`${LABEL}: the /context reply wasn't a context report`);
      return found;
    };

    /** Closes, waits, deletes the fork, if one was made; a step that hangs stops the side adapter. */
    const cleanUp = async () => {
      if (starting) {
        // The side adapter never came up in time: stop it, as the usage probe does. At close the
        // window stops it anyway.
        if (!closed) side.drop();
        return;
      }
      // At close there is no time to wait for a fork still being made; it is left (accepted cost).
      const id = closed
        ? forkId
        : await withTimeout(
            fork.catch(() => undefined),
            cleanupTimeoutMs,
          );
      if (id === TIMED_OUT) {
        report(`${LABEL}: the fork never answered; stopping the side adapter`);
        side.drop(session);
        return;
      }
      if (id === undefined || !session) return;
      const host = session;
      // Remembered first, so even a fork whose close or delete failed is swept later.
      swept.set(id, { at: now(), sweeps: 0 });
      if ((await onFork(host, "session/close", id)) === TIMED_OUT) {
        report(`${LABEL}: closing fork ${id} timed out; stopping the side adapter`);
        side.drop(host);
        return;
      }
      await sleep(settleMs);
      const deleted = await onFork(host, "session/delete", id);
      swept.set(id, { at: now(), sweeps: 0 });
      if (deleted === TIMED_OUT) {
        report(`${LABEL}: deleting fork ${id} timed out; stopping the side adapter`);
        side.drop(host);
      }
    };

    const work = attempt().finally(() => heard?.stop());
    const answer = withTimeout(Promise.race([work, aborted]), timeoutMs).then(
      (value) => {
        if (value === ABORTED) return undefined;
        if (value !== TIMED_OUT) return value;
        report(`${LABEL}: /context timed out after ${Math.round(timeoutMs / 1000)}s`);
        return undefined;
      },
      (error: unknown) => {
        report(`${LABEL}: ${errorMessage(error)}`);
        return undefined;
      },
    );
    // The answer doesn't wait for the clean-up; the next measure and close() do.
    // The next measure also waits for the attempt itself (a timed-out sweep may still run); the
    // clean-up ends its fork, so that wait is short, and bounded anyway.
    const done = answer
      .then(() => {
        over = true;
        return cleanUp();
      })
      .then(() => {
        heard?.stop();
        // At close with no fork id yet, the fork still being made is left (see cleanUp): don't wait on it.
        if (closed && forkId === undefined) return undefined;
        return withTimeout(
          work.catch(() => undefined),
          cleanupTimeoutMs,
        );
      });
    return { answer, done };
  };

  return {
    measure(sessionId, cwd) {
      if (closed) return Promise.resolve(undefined);
      const turn = tail.then(() => (closed ? undefined : run(sessionId, cwd)));
      tail = turn.then((t) => t?.done);
      return turn.then((t) => t?.answer);
    },
    async close() {
      closed = true;
      abort();
      const finish = async () => {
        await tail;
        if (swept.size === 0) return;
        // Only through the adapter that is up: a fresh one at quit would cost seconds.
        const session = side.current();
        if (session) await sweep(session, true);
        else report(`${LABEL}: no live side adapter at close; ${swept.size} fork(s) not swept`);
      };
      if ((await withTimeout(finish(), closeBudgetMs)) === TIMED_OUT) {
        report(
          `${LABEL}: close ran out of time; left: ${[...swept.keys()].join(", ") || "the fork in flight"}`,
        );
      }
      swept.clear();
    },
  };
}
