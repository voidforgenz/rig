/**
 * `~/.rig/housekeeping/`: whether housekeeping is on, the sessions it may read, the memories it
 * proposed and what it spent. Several Rig windows share the folder, so each session and proposal is
 * its own file and nothing holds a whole list. Only the user can read it.
 */
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { pidAlive } from "../platform/pid.ts";
import { readRuns, writeAtomic } from "./runs.ts";

const DAY_MS = 24 * 60 * 60_000;
/** A proposal nobody looked at is dropped after this long, and a decided one forgotten. */
export const EXPIRES_MS = 30 * DAY_MS;
const DECIDED_KEPT_MS = 180 * DAY_MS;

export const MEMORY_TYPES = ["user", "feedback", "project", "reference"] as const;

const MEMORY = {
  /** The file's name, without `.md`. */
  name: z.string(),
  type: z.enum(MEMORY_TYPES),
  description: z.string(),
  body: z.string(),
};
export type MemoryText = z.infer<z.ZodObject<typeof MEMORY>>;

const PROPOSAL = z.object({
  v: z.literal(1),
  id: z.string().regex(/^[\w-]+$/),
  ...MEMORY,
  status: z.enum(["waiting", "accepted", "rejected"]),
  at: z.number(),
  decidedAt: z.number().optional(),
  /** The project's folder, and Claude's memory folder for it. */
  project: z.string(),
  dir: z.string(),
});
export type Proposal = z.infer<typeof PROPOSAL>;

const PERIOD = z.object({ from: z.number(), to: z.number() });
export type Period = z.infer<typeof PERIOD>;

const SESSION = z.object({
  v: z.literal(1),
  sessionId: z.string().regex(/^[0-9a-f-]{36}$/i),
  project: z.string(),
  /** When it was open in a Rig tab with housekeeping on. Only what was said then may be read. */
  periods: z.array(PERIOD),
  /** It began with a handoff text, which sums up another session. */
  handedOff: z.boolean().optional(),
  failures: z.number(),
});
export type SeenSession = z.infer<typeof SESSION>;
/** An id that is safe as a file name, as Claude Code's are. */
export const isSessionId = (id: string) => SESSION.shape.sessionId.safeParse(id).success;

const SETTINGS = z.object({
  v: z.literal(1),
  on: z.boolean(),
  paused: z.boolean(),
  /** Why it paused itself. */
  problem: z.string().optional(),
  /** Since when. A window that missed a pause sees by this that there was one. */
  since: z.number().optional(),
});
export type HousekeepingSettings = Omit<z.infer<typeof SETTINGS>, "v">;

/** What the window and the start screen show. */
export interface HousekeepingState extends HousekeepingSettings {
  /** To decide on, this project's first. */
  waiting: Proposal[];
  monthUsd: number;
  /** The memory accepted last in this window, while it can be taken back. */
  undoable?: string;
  /** At the limit of waiting proposals: nothing more is read. */
  full: boolean;
  /** Why nothing is read at the moment, when that isn't obvious. */
  note?: string;
}

const SPEND = z.object({ at: z.number(), usd: z.number(), project: z.string() });
type Spend = z.infer<typeof SPEND>;

export interface HousekeepingStore {
  dir: string;
  settings(): HousekeepingSettings;
  saveSettings(settings: HousekeepingSettings): void;
  /** Longest closed first. */
  sessions(): SeenSession[];
  session(sessionId: string): SeenSession | undefined;
  saveSession(session: Omit<SeenSession, "v">): void;
  forgetSession(sessionId: string): void;
  /** Every proposal, oldest first; expired ones are deleted on the way. */
  proposals(now: number): Proposal[];
  saveProposal(proposal: Omit<Proposal, "v">): void;
  addSpend(spend: Spend): void;
  /** What was spent since `from`. */
  spent(from: number): number;
  /** Runs `work` unless another Rig window is at it; undefined then. */
  exclusive<T>(work: () => Promise<T>): Promise<T | undefined>;
  /** Sessions on screen in a Rig that is still running. */
  openSessions(among: ReadonlySet<string>): Set<string>;
}

const OFF: HousekeepingSettings = { on: false, paused: false };

export function housekeepingStore(home: string): HousekeepingStore {
  const dir = join(home, "housekeeping");
  const path = (...parts: string[]) => join(dir, ...parts);
  const ready = (...parts: string[]) => {
    mkdirSync(path(...parts), { recursive: true, mode: 0o700 });
    // A folder made by an older umask, or by hand, gets the same.
    chmodSync(dir, 0o700);
  };
  const write = (file: string, value: object) =>
    writeAtomic(file, JSON.stringify({ v: 1, ...value }));

  const readAll = <T>(folder: string, schema: z.ZodType<T>): T[] => {
    let names: string[];
    try {
      names = readdirSync(path(folder));
    } catch {
      return [];
    }
    return names.flatMap((name) => {
      const value = name.endsWith(".json") ? readJson(path(folder, name), schema) : undefined;
      return value === undefined ? [] : [value];
    });
  };

  return {
    dir,
    settings() {
      const read = readJson(path("settings.json"), SETTINGS);
      if (!read) return { ...OFF };
      const { v: _, ...settings } = read;
      return settings;
    },
    saveSettings(settings) {
      ready();
      write(path("settings.json"), settings);
    },
    sessions: () =>
      readAll("sessions", SESSION).sort((a, b) => lastPeriod(a).to - lastPeriod(b).to),
    session: (id) =>
      isSessionId(id) ? readJson(path("sessions", `${id}.json`), SESSION) : undefined,
    saveSession(session) {
      ready("sessions");
      write(path("sessions", `${session.sessionId}.json`), session);
    },
    forgetSession: (id) => rmSync(path("sessions", `${id}.json`), { force: true }),
    proposals(now) {
      return readAll("proposals", PROPOSAL)
        .filter((p) => {
          const kept = p.status === "waiting" ? EXPIRES_MS : DECIDED_KEPT_MS;
          if (now - (p.decidedAt ?? p.at) <= kept) return true;
          try {
            rmSync(path("proposals", `${p.id}.json`), { force: true });
          } catch {
            // Not ours to delete, or in use: it stays out of the list all the same.
          }
          return false;
        })
        .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    },
    saveProposal(proposal) {
      ready("proposals");
      write(path("proposals", `${proposal.id}.json`), proposal);
    },
    addSpend(spend) {
      ready();
      appendFileSync(path("spend.jsonl"), `${JSON.stringify(spend)}\n`);
    },
    spent(from) {
      let text: string;
      try {
        text = readFileSync(path("spend.jsonl"), "utf8");
      } catch {
        return 0;
      }
      let usd = 0;
      for (const line of text.split("\n")) {
        const spend = parse(line, SPEND);
        if (spend && spend.at >= from) usd += spend.usd;
      }
      return usd;
    },
    async exclusive(work) {
      ready();
      const lock = path("lock");
      const mine = crypto.randomUUID();
      if (!takeLock(lock, mine)) return undefined;
      try {
        return await work();
      } finally {
        // One held too long may have been taken over.
        if (readJson(lock, LOCK)?.id === mine) rmSync(lock, { force: true });
      }
    },
    openSessions(among) {
      const open = new Set<string>();
      for (const run of readRuns(home)) {
        const held = run.tabs
          .map((t) => t.sessionId)
          .filter((id) => among.has(id) && !open.has(id));
        if (held.length > 0 && pidAlive(run.pid, run.startedAt))
          for (const id of held) open.add(id);
      }
      return open;
    },
  };
}

/** The latest time a session was open. */
export const lastPeriod = (session: Pick<SeenSession, "periods">): Period =>
  session.periods.at(-1) ?? { from: 0, to: 0 };

const LOCK = z.object({ id: z.string(), pid: z.number(), at: z.number() });
/** Longer than any call: past it the holder hangs, or its pid is some other program's by now. */
const LOCK_MS = 15 * 60_000;

/** A lock left by a Rig that is gone is taken over. */
function takeLock(lock: string, id: string): boolean {
  const text = JSON.stringify({ id, pid: process.pid, at: Date.now() });
  const take = () => {
    try {
      writeFileSync(lock, text, { flag: "wx" });
      return true;
    } catch {
      return false;
    }
  };
  if (take()) return true;
  const holder = readJson(lock, LOCK);
  if (holder && Date.now() - holder.at < LOCK_MS && pidAlive(holder.pid, holder.at)) return false;
  // Another window may be writing it this moment.
  if (!holder && Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? 0) < 1_000) {
    return false;
  }
  // Moving it can work for one window only.
  const dead = `${lock}.${id}`;
  try {
    renameSync(lock, dead);
  } catch {
    return false;
  }
  const moved = readJson(dead, LOCK);
  rmSync(dead, { force: true });
  // It was the dead one, not one taken in between: that window's `exclusive` goes on without a lock,
  // so this one leaves the field to it.
  return moved?.id === holder?.id && take();
}

function readJson<T>(path: string, schema: z.ZodType<T>): T | undefined {
  try {
    return parse(readFileSync(path, "utf8"), schema);
  } catch {
    return undefined;
  }
}

function parse<T>(text: string, schema: z.ZodType<T>): T | undefined {
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
