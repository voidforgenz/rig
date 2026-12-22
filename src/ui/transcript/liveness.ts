import { type Accessor, createMemo, untrack } from "solid-js";
import { isShell } from "../../detectors/tools.ts";
import type { TranscriptItem, TranscriptState } from "../../state/transcript.ts";
import { sanitize, toPlainText } from "../../text/sanitize.ts";
import { isQueryTitle, toolLabel } from "./tool-label.ts";

/** Sanitised only: the component that draws the verb (`ActivitySpans`) masks it. */
const plain = (text: string) => toPlainText(sanitize(text));

/** Silence after which the activity line says so, and after which it warns. */
export const QUIET_MS = 20_000;
export const QUIET_WARN_MS = 90_000;

const VERBS = ["tinkering", "pondering", "brewing", "noodling", "scheming", "untangling"];

/** The thinking verb for a turn, steady for the turn's start time (`seed`, in ms). */
export function playfulVerb(seed: number): string {
  return VERBS[Math.abs(Math.floor(seed / 1000)) % VERBS.length] as string;
}

export interface Activity {
  verb: string;
  /**
   * When the verb is `running <label>`: the label, and whether it is a shell command or query
   * title, so `ActivitySpans` masks it as the thread's tool rows do.
   */
  running?: { label: string; command: boolean };
  /** Since the last prompt was sent. */
  elapsedMs: number;
  /** Time since anything last happened in the tab; absent while it is recent or we wait on you. */
  quiet?: { ms: number; level: "muted" | "warn" };
}

/** What a running turn is doing right now, for the activity line above the input. */
export function activity(input: {
  items: TranscriptItem[];
  times: TranscriptState["times"];
  lastUpdateAt?: number;
  waiting: boolean;
  now: number;
}): Activity {
  const { items, times, now } = input;
  const userAt = items.findLastIndex((item) => item.kind === "user");
  const user = items[userAt];
  const startedAt = user ? times[user.key]?.startedAt : undefined;
  const elapsedMs = startedAt === undefined ? 0 : Math.max(0, now - startedAt);
  const sent = items.findLast((item) => item.kind === "user" && !item.queued);
  const seed = (sent && times[sent.key]?.startedAt) || 0;
  if (input.waiting) return { verb: "waiting for you", elapsedMs };
  const latest = userAt < 0 ? undefined : items[items.length - 1];
  const tool =
    latest?.kind === "tool" && (latest.status === "in_progress" || latest.status === "pending")
      ? latest
      : undefined;
  const running = tool && {
    label: plain(toolLabel(tool).name),
    command: isShell(tool) || isQueryTitle(tool),
  };
  const verb = running
    ? `running ${running.label}`
    : latest?.kind === "agent"
      ? "writing"
      : playfulVerb(seed);
  const base = running ? { verb, running, elapsedMs } : { verb, elapsedMs };
  const ms = input.lastUpdateAt === undefined ? 0 : now - input.lastUpdateAt;
  return ms >= QUIET_MS
    ? { ...base, quiet: { ms, level: ms >= QUIET_WARN_MS ? "warn" : "muted" } }
    : base;
}

/**
 * When `key` last changed to a new defined value, read from `now` at that moment; undefined while
 * `key` is. A caller keys on the phase, not on progress inside it, so a download's percent
 * changing doesn't restart its clock.
 */
export function createSince(
  key: Accessor<string | undefined>,
  now: Accessor<number>,
): Accessor<number | undefined> {
  let previous: string | undefined;
  return createMemo<number | undefined>((since) => {
    const k = key();
    const changed = k !== previous;
    previous = k;
    return k === undefined ? undefined : changed ? untrack(now) : since;
  });
}
