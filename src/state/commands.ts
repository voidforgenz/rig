/** The text side of slash commands: finding, completing and colouring them. Rig's own are in ui/commands.ts. */
import { BUNDLE_PLUGIN } from "../bundle/files.ts";
import type { CommandInfo } from "./events.ts";

export interface CommandMatch extends CommandInfo {
  source: "rig" | "agent";
}

export const MAX_MATCHES = 8;

/** A `/word` the cursor sits at the end of; `start` is its slash, `end` the cursor. */
export interface CommandWord {
  start: number;
  end: number;
  query: string;
  /** Only whitespace comes before it: a lone command here runs on Enter. */
  atStart: boolean;
}

/**
 * The partial command under the cursor, anywhere in the text: a slash at the
 * start or after whitespace, no further slash (so paths stay plain), and the cursor at its end.
 */
export function commandAt(text: string, cursor: number): CommandWord | undefined {
  const after = text[cursor];
  if (after !== undefined && !/\s/.test(after)) return undefined;
  const m = /(^|\s)\/([^\s/]*)$/.exec(text.slice(0, cursor));
  if (!m) return undefined;
  const start = m.index + (m[1] ?? "").length;
  return { start, end: cursor, query: m[2] ?? "", atStart: text.slice(0, start).trim() === "" };
}

/** The text with the word replaced by `/name ` and the cursor just after the space. */
export function completeAt(
  text: string,
  word: CommandWord,
  name: string,
): { text: string; cursor: number } {
  const inserted = `/${name} `;
  const rest = text.slice(word.end).replace(/^ /, "");
  return {
    text: text.slice(0, word.start) + inserted + rest,
    cursor: word.start + inserted.length,
  };
}

/** Punctuation that may follow a command name in a sentence without being part of it. */
const TRAILING = /[.,!?:;)]+$/;

/**
 * Ranges to colour in the input: any known command as the first word; further in, only the agent's
 * commands and skills, since Rig's own run only when typed alone.
 */
export function commandSpans(
  text: string,
  rigNames: readonly string[],
  agentNames: readonly string[],
): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  const first = text.length - text.trimStart().length;
  for (const m of text.matchAll(/(?<=^|\s)\/\S+/g)) {
    const name = m[0].slice(1).replace(TRAILING, "");
    if (name === "" || name.includes("/")) continue;
    const known =
      m.index === first
        ? rigNames.includes(name) || agentNames.includes(name)
        : agentNames.includes(name) && !rigNames.includes(name);
    if (known) spans.push({ start: m.index, end: m.index + 1 + name.length });
  }
  return spans;
}

/**
 * Claude Code lists Rig's bundled skills as `rig-skills:<name>`, but a bare `/<name>` runs them
 * unless a user or project skill has that name. Show the bare name, and hide the bundled one when
 * a plain one exists. Display only: what the user types is never rewritten.
 */
export function presentAgentCommands(commands: readonly CommandInfo[]): CommandInfo[] {
  const prefix = `${BUNDLE_PLUGIN}:`;
  const plain = new Set(commands.map((c) => c.name));
  const out: CommandInfo[] = [];
  for (const c of commands) {
    if (!c.name.startsWith(prefix) || c.name.length === prefix.length) {
      out.push(c);
      continue;
    }
    const bare = c.name.slice(prefix.length);
    if (!plain.has(bare)) out.push({ ...c, name: bare });
  }
  return out;
}
