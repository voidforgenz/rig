/** The prompt that makes the adapter answer with its context report, without a model call. */
export const CONTEXT_PROMPT = "/context";

/** The six context types the HUD draws. */
export type ContextGroup = "messages" | "system" | "tools" | "memory" | "skills" | "buffer";

/** What a `/context` reply says: the window reading and the grouped category sizes, in tokens. */
export interface ContextReport {
  model?: string;
  used: number;
  size: number;
  groups: Record<ContextGroup, number>;
}

/** Table row label (lowercase) to the group it counts toward. Deferred rows and Free space are absent. */
const ROW_GROUP: Record<string, ContextGroup> = {
  messages: "messages",
  "system prompt": "system",
  "mcp server instructions": "system",
  "system tools": "tools",
  "mcp tools": "tools",
  "memory files": "memory",
  skills: "skills",
  "custom agents": "skills",
  "autocompact buffer": "buffer",
};

const TOKENS_LINE = /^\*\*Tokens:\*\*\s*(\S+)\s*\/\s*(\S+)/;
const MODEL_LINE = /^\*\*Model:\*\*\s*(\S+)/;

/** `2.5k`, `1m`, `< 20`, `~340` or `1234` as a token count; undefined when it is none of those. */
function tokens(text: string): number | undefined {
  const match = /^(?:<\s*|~)?(\d+(?:\.\d+)?)\s*([km])?$/i.exec(text.trim());
  if (!match) return undefined;
  if (text.trim().startsWith("<")) return 0;
  const unit = match[2]?.toLowerCase();
  const scale = unit === "k" ? 1000 : unit === "m" ? 1_000_000 : 1;
  return Math.round(Number(match[1]) * scale);
}

/** Parses the adapter's `/context` markdown; undefined when it is not a report or has no Tokens line. */
export function parseContextReply(markdown: string): ContextReport | undefined {
  const lines = markdown.split("\n").map((l) => l.trim());
  if (!lines.includes("## Context Usage")) return undefined;

  let model: string | undefined;
  let used: number | undefined;
  let size: number | undefined;
  const groups: Record<ContextGroup, number> = {
    messages: 0,
    system: 0,
    tools: 0,
    memory: 0,
    skills: 0,
    buffer: 0,
  };

  let inTable = false;
  for (const line of lines) {
    if (line.startsWith("### ")) {
      inTable = line === "### Estimated usage by category";
      continue;
    }
    if (inTable) {
      const [, label = "", value = ""] = line.split("|").map((c) => c.trim());
      const group = ROW_GROUP[label.toLowerCase()];
      const count = group ? tokens(value) : undefined;
      if (group && count !== undefined) groups[group] += count;
      continue;
    }
    model ??= MODEL_LINE.exec(line)?.[1];
    const reading = TOKENS_LINE.exec(line);
    if (reading && used === undefined) {
      used = tokens(reading[1] ?? "");
      size = tokens(reading[2] ?? "");
    }
  }

  if (used === undefined || size === undefined) return undefined;
  return model ? { model, used, size, groups } : { used, size, groups };
}
