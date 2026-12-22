/** The prompt that makes the adapter answer with its usage report, without a model call. */
export const USAGE_PROMPT = "/usage";

/** One rate-limit window: how much is used and, when the adapter says, when it resets. */
export interface LimitWindow {
  percent: number;
  resets?: string;
  /** When it resets, epoch ms: from a live window, or parsed from the `/usage` text. */
  resetsAt?: number;
}

/** The limits parsed from a `/usage` reply. `available` is false when the reply has no limits. */
export interface Limits {
  fiveHour?: LimitWindow;
  week?: LimitWindow;
  models: Array<{ name: string } & LimitWindow>;
  available: boolean;
}

const LIMIT_LINE = /^\*\*(.+?)\*\* — \*\*(\d+(?:\.\d+)?)%\*\*(?: · Resets (.+))?$/;

/** Parses the adapter's `/usage` markdown (usage-markdown.js `formatUsageResponse`); undefined when it is not a usage reply. */
export function parseUsageReply(markdown: string): Limits | undefined {
  const lines = markdown.split("\n").map((l) => l.trimEnd());
  if (!lines.some((l) => l.trim() === "## Usage")) return undefined;

  const limits: Limits = { models: [], available: false };
  const start = lines.findIndex((l) => l.trim() === "### Limits");
  if (start === -1) return limits;

  for (const line of lines.slice(start + 1)) {
    if (line === "---" || line.startsWith("#")) break;
    const match = LIMIT_LINE.exec(line);
    if (!match) continue;
    const label = (match[1] ?? "").replace(/\\(.)/g, "$1");
    const window: LimitWindow = { percent: Number(match[2]) };
    if (match[3]) window.resets = match[3];

    if (label === "5-hour limit") limits.fiveHour = window;
    else if (label === "Weekly · all models") limits.week = window;
    else if (label.startsWith("Weekly · "))
      limits.models.push({ name: label.slice("Weekly · ".length), ...window });
    else continue;
    limits.available = true;
  }
  return limits;
}
