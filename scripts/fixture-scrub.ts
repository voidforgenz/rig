/**
 * Scrubbing for recorded adapter traffic before it enters the repo.
 * Paths are rewritten (sample project -> /repo, home -> /home/user), the login name left outside
 * paths (an `ls -l` owner column) becomes `user`, emails and secret-shaped strings are masked, and
 * adapter stderr records are dropped. The user's own skill and agent lists (available commands,
 * `agent` config choices) are replaced with generic entries.
 */
import { basename } from "node:path";

export interface ScrubOptions {
  home: string;
  sampleProject: string;
}

export interface ScrubResult {
  text: string;
  masked: number;
  dropped: number;
}

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "user@example.com"],
  [/sk-[A-Za-z0-9_-]{16,}/g, "sk-[REDACTED]"],
  [/gh[pousr]_[A-Za-z0-9]{20,}/g, "gh_[REDACTED]"],
  [/AKIA[0-9A-Z]{16}/g, "AKIA[REDACTED]"],
  [/xox[abposr]-[A-Za-z0-9-]{10,}/g, "xox-[REDACTED]"],
  [/Bearer [A-Za-z0-9._~+/=-]+/g, "Bearer [REDACTED]"],
];

export function scrubFixture(input: string, opts: ScrubOptions): ScrubResult {
  let masked = 0;
  let dropped = 0;
  const out: string[] = [];
  const name = basename(opts.home);
  const login = name
    ? new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g")
    : undefined;

  input.split("\n").forEach((raw, index) => {
    if (raw.trim() === "") return;
    let record: { kind?: unknown; data?: unknown };
    try {
      record = JSON.parse(raw);
    } catch {
      throw new Error(`fixture line ${index + 1} is not valid JSON`);
    }
    if (record.kind === "stderr") {
      dropped++;
      return;
    }

    trimPersonalLists(record.data);
    let text = JSON.stringify(record)
      .split(opts.sampleProject)
      .join("/repo")
      .split(opts.home)
      .join("/home/user");
    if (login) {
      text = text.replace(login, () => {
        masked++;
        return "user";
      });
    }
    for (const [pattern, replacement] of SECRET_PATTERNS) {
      text = text.replace(pattern, () => {
        masked++;
        return replacement;
      });
    }
    JSON.parse(text); // a mask must never break the record
    out.push(text);
  });

  return { text: out.length ? `${out.join("\n")}\n` : "", masked, dropped };
}

const GENERIC_COMMANDS = [
  {
    name: "compact",
    description: "Clear conversation history but keep a summary in context",
    input: null,
  },
  { name: "clear", description: "Clear conversation history and free up context", input: null },
  { name: "example-skill", description: "An example user skill (user)", input: { hint: "<task>" } },
];

const GENERIC_AGENT = {
  value: "example-agent",
  name: "example-agent",
  description: "An example agent",
};

type Json = Record<string, unknown>;

/** Mutates a record's data: command lists and `agent` config choices become generic. */
function trimPersonalLists(data: unknown): void {
  if (typeof data !== "object" || data === null) return;
  const holders: Json[] = [data as Json];
  const update = (data as Json).update;
  if (typeof update === "object" && update !== null) holders.push(update as Json);

  for (const holder of holders) {
    if (Array.isArray(holder.availableCommands)) holder.availableCommands = GENERIC_COMMANDS;
    if (!Array.isArray(holder.configOptions)) continue;
    for (const option of holder.configOptions as Json[]) {
      if (option.id !== "agent" || !Array.isArray(option.options)) continue;
      const current = (option.options as Json[]).filter((c) => c.value === option.currentValue);
      option.options = [...current, GENERIC_AGENT];
    }
  }
}
