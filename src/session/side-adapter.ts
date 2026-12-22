/**
 * The window's side adapter: one Claude adapter process per Rig window that
 * serves the probes and never a tab. Its home session lives in its own cwd (`~/.rig/usage-probe/`)
 * so it never shows in a project's /resume list; the usage probe asks there, and the context probe
 * forks tab sessions on the same process. Everything it hears goes to its own event log, which no
 * tab reads and which keeps only a short tail (a probe captures its own events while it runs), and
 * anything it is asked is answered cancelled.
 */
import { mkdirSync } from "node:fs";
import type { ClientContext } from "@agentclientprotocol/sdk/unstable";
import type { AdapterLink, Launch } from "../acp/client.ts";
import { createEventLog, type EventLog } from "../state/event-log.ts";
import type { RigEvent } from "../state/events.ts";
import { createSessionController, type SessionController } from "./controller.ts";

/** How many of its newest events the side log keeps; probes capture their own events as they run. */
export const SIDE_LOG_KEEP = 32;

/** A live side adapter. */
export interface SideSession {
  /** The home session, in the side adapter's own cwd. */
  home: SessionController;
  /** Raw requests on the same adapter: forks of tab sessions, their prompts, their deletes. */
  readonly agent: ClientContext;
}

/** The side log's events from `capture()` until `stop()`. */
export interface Capture {
  readonly events: readonly RigEvent[];
  /** The message of the last failure captured, if any. */
  failure(): string | undefined;
  /** Stops capturing (idempotent). */
  stop(): void;
}

export interface SideAdapter {
  /** The newest SIDE_LOG_KEEP events of every side session. No tab reads it. */
  readonly log: EventLog;
  /** Starts capturing the side log's events; the caller stops it when done. */
  capture(): Capture;
  /** The side session, started when needed; undefined if it isn't live (reported as `label`, then dropped). */
  live(label: string): Promise<SideSession | undefined>;
  /** The side session if it is live right now; never starts one. */
  current(): SideSession | undefined;
  /** Stops and forgets `session` (default: the current one), so the next `live` starts afresh. */
  drop(session?: SideSession): void;
  /** Stops the adapter; later `live` calls answer undefined. */
  close(): Promise<void>;
}

export interface SideAdapterOptions {
  /** The Claude profile's launcher, its adapter running in `cwd`. */
  launch: Launch;
  /** The home session's own directory (`~/.rig/usage-probe/`), created on the first start. */
  cwd: string;
  /** Where failures go (the debug log); never a tab. */
  report?(message: string): void;
}

export function createSideAdapter(opts: SideAdapterOptions): SideAdapter {
  const log = createEventLog({ keep: SIDE_LOG_KEEP });
  const report = opts.report ?? (() => {});
  let current: SideSession | undefined;
  let starting: Promise<SideSession | undefined> | undefined;
  let closed = false;

  const isLive = (session: SideSession) =>
    session.home.status === "ready" || session.home.status === "running";

  const capture = (): Capture => {
    const events: RigEvent[] = [];
    const stop = log.subscribe((batch) => {
      events.push(...batch);
    });
    return {
      events,
      failure() {
        const failure = events.findLast((e) => e.type === "failure");
        return failure?.type === "failure" ? failure.message : undefined;
      },
      stop() {
        stop();
      },
    };
  };

  const drop = (session = current) => {
    if (!session) return;
    if (current === session) current = undefined;
    void session.home.shutdown().catch(() => {});
  };

  const begin = async (label: string) => {
    mkdirSync(opts.cwd, { recursive: true });
    const started = capture();
    let link: AdapterLink | undefined;
    const home = createSessionController({
      log,
      cwd: opts.cwd,
      cancelAsks: true,
      launch: (connect) => {
        link = opts.launch(connect);
        return link;
      },
    });
    const session: SideSession = {
      home,
      get agent() {
        if (!link) throw new Error("the side adapter has not launched");
        return link.agent;
      },
    };
    current = session;
    try {
      await home.start();
    } finally {
      started.stop();
    }
    // Dropped or closed while it started: whoever did that has said why.
    if (current !== session) return undefined;
    if (isLive(session)) return session;
    report(`${label} didn't start: ${started.failure() ?? home.status}`);
    drop(session);
    return undefined;
  };

  return {
    log,
    live(label) {
      if (closed) return Promise.resolve(undefined);
      if (current && isLive(current)) return Promise.resolve(current);
      if (!starting) {
        drop(current);
        starting = begin(label).finally(() => {
          starting = undefined;
        });
      }
      return starting;
    },
    current() {
      return current && isLive(current) ? current : undefined;
    },
    drop,
    capture,
    async close() {
      closed = true;
      const session = current;
      current = undefined;
      await session?.home.shutdown();
    },
  };
}

/** What `withTimeout` answers when the time ran out first. */
export const TIMED_OUT = Symbol("timed out");

/** `work`'s value, or TIMED_OUT after `ms`; a rejection of `work` in time is passed on. */
export async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  work.catch(() => {});
  try {
    return await Promise.race([work, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}
