/**
 * The RISK section as a rulebook: every rule Rig watches, in plain
 * words and a fixed order, with its count and the last thing that tripped it.
 */
import type { RiskFlag, RiskRule } from "../../detectors/risk.ts";
import { isSeparator, splitPath } from "../../platform/paths.ts";
import { clip } from "../../text/format.ts";

/** The rows, in the order they are drawn. */
export const RULEBOOK: readonly RiskRule[] = ["destructive", "critical", "outside_cwd", "manifest"];

/** A rule's name for the row; `project` is the cwd's folder name. */
export function ruleName(rule: RiskRule, project: string): string {
  switch (rule) {
    case "destructive":
      return "Deletes files";
    case "critical":
      return "Sensitive area";
    case "outside_cwd":
      return `Writes outside ${project}/`;
    case "manifest":
      return "Changes dependencies";
  }
}

/** The theme colour a rule's glyph, name and count take while it has hits. */
export function ruleTone(rule: RiskRule): "danger" | "warn" | "info" {
  return rule === "destructive" ? "danger" : rule === "manifest" ? "info" : "warn";
}

export interface RuleRow {
  rule: RiskRule;
  count: number;
  /** The newest hit; none while the rule has no hits. */
  latest?: RiskFlag;
}

/** One row per rule in `RULEBOOK` order, zero-hit rules included. */
export function rulebookRows(flags: readonly RiskFlag[]): RuleRow[] {
  return RULEBOOK.map((rule) => {
    const hits = flags.filter((f) => f.rule === rule);
    const latest = hits.reduce<RiskFlag | undefined>(
      (best, f) => (best === undefined || f.seq >= best.seq ? f : best),
      undefined,
    );
    return latest === undefined ? { rule, count: 0 } : { rule, count: hits.length, latest };
  });
}

/**
 * The section key's numbers: deletes, and warnings as tool calls with any other flag, so one edit
 * that is both sensitive and outside the project counts once.
 */
export function riskTotals(flags: readonly RiskFlag[]): { deletes: number; warnings: number } {
  const deletes = flags.filter((f) => f.rule === "destructive").length;
  const warned = new Set(flags.filter((f) => f.rule !== "destructive").map((f) => f.toolCallId));
  return { deletes, warnings: warned.size };
}

/** How long ago a hit was: `12s ago`, `2m ago`, `1h ago`. */
export function hitAge(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ago` : `${Math.floor(m / 60)}h ago`;
}

/** A path fitted to `width` from the left: leading folders become `…/`, the filename stays. */
export function tailPath(
  path: string,
  width: number,
  platform: NodeJS.Platform = process.platform,
): string {
  if (width <= 0) return "";
  if (Bun.stringWidth(path) <= width) return path;
  const segments = splitPath(path, platform).filter(Boolean);
  // Rejoined with the path's last separator: `/`, or `\` for most Windows paths.
  const sep = [...path].findLast((c) => isSeparator(c, platform)) ?? "/";
  const name = segments.at(-1) ?? path;
  if (Bun.stringWidth(name) + 2 > width) return `…${[...name].slice(-(width - 1)).join("")}`;
  let tail = name;
  for (const segment of segments.slice(0, -1).reverse()) {
    const next = `${segment}${sep}${tail}`;
    if (Bun.stringWidth(next) + 2 > width) break;
    tail = next;
  }
  return `…${sep}${tail}`;
}

/**
 * A one-line command fitted to `width` by "head + left-cut": the words before
 * the first word after the verb that holds `/` stay, the rest is cut from the left at a `/`
 * (`rm -rf …/scratchpad/demo`). Cuts skip `//` runs and keep text after their `/`. No `/`, or no
 * cut that fits: the end is clipped with `…`. On win32 `\` counts as `/`.
 */
export function fitCommand(
  command: string,
  width: number,
  platform: NodeJS.Platform = process.platform,
): string {
  if (width <= 0) return "";
  if (Bun.stringWidth(command) <= width) return command;
  const sep = (c: string | undefined) => isSeparator(c, platform);
  const words = command.split(" ");
  const at = words.findIndex((w, i) => i > 0 && [...w].some(sep));
  if (at > 0) {
    const head = words.slice(0, at).join(" ");
    const rest = words.slice(at).join(" ");
    const room = width - Bun.stringWidth(head) - 1;
    for (let i = 0; i < rest.length - 1; i++) {
      if (!sep(rest[i]) || sep(rest[i - 1]) || sep(rest[i + 1])) continue;
      const tail = `…${rest.slice(i)}`;
      if (Bun.stringWidth(tail) <= room) return `${head} ${tail}`;
    }
  }
  return clip(command, width);
}

/** A rule row's muted second line, fitted to `width`. */
export function subjectLine(
  flag: RiskFlag,
  width: number,
  platform: NodeJS.Platform = process.platform,
): string {
  switch (flag.rule) {
    case "destructive":
      return fitCommand((flag.part ?? flag.subject).replace(/\s+/g, " ").trim(), width, platform);
    case "critical": {
      const reason = flag.label.replace(/^critical:\s*/, "");
      const room = width - Bun.stringWidth(reason) - 2;
      return room > 0
        ? `${reason}  ${tailPath(flag.subject, room, platform)}`
        : clip(reason, width);
    }
    default:
      return tailPath(flag.subject, width, platform);
  }
}
