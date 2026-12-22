import type { PlanEntry } from "./stages.ts";

const MAX_LOOPS = 5;

export interface RecapBlock {
  recap?: string;
  loops: string[];
}

/** Lowercase, spaces collapsed: the key open loops are deduped and closed by. */
export function normalise(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Unfinished task contents first, then observed loops, deduped ignoring case and spacing. */
export function openLoops(tasks: PlanEntry[], observed: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const candidates = [
    ...tasks.filter((t) => t.status !== "completed").map((t) => t.content),
    ...observed,
  ];
  for (const text of candidates) {
    const key = normalise(text);
    if (key === "" || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

export function recapBlock(recap: string | undefined, loops: string[]): RecapBlock | undefined {
  const capped = loops.slice(0, MAX_LOOPS);
  if (recap === undefined && capped.length === 0) return undefined;
  return recap === undefined ? { loops: capped } : { recap, loops: capped };
}

export function recapKey(block: RecapBlock): string {
  return JSON.stringify([block.recap ?? null, block.loops]);
}

export function shouldShowRecap(a: {
  now: number;
  lastInputAt: number | undefined;
  idleMs: number;
  lastShownKey?: string;
  key: string;
}): boolean {
  const idle = a.lastInputAt === undefined || a.now - a.lastInputAt >= a.idleMs;
  return idle && a.key !== a.lastShownKey;
}
