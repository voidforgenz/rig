/**
 * What the detectors read from a tool call: its shell command, the files it writes and the new
 * text it writes. Read from the tool name, ACP kind, rawInput and diff content; never from `_meta`.
 */
import type { ToolContent, ToolFields } from "../state/events.ts";

export interface ToolFacts {
  toolName?: string;
  kind?: string;
  rawInput?: unknown;
  content?: ToolContent[];
}

export interface Write {
  path: string;
  /** The text written, when the call carries it. */
  text?: string;
}

const WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/** `mcp__plugin_x__Edit` is the plugin's Edit tool. */
function baseName(toolName: string | undefined): string | undefined {
  return toolName?.split("__").at(-1);
}

/**
 * A shell command: Claude Code's Bash (a plugin's too), or ACP kind `execute`. The one test for
 * detectors (`kind`) and the UI's transcript items and requests (`toolKind`).
 */
export function isShell(tool: {
  toolName?: string | undefined;
  kind?: string | undefined;
  toolKind?: string | undefined;
}): boolean {
  return (
    baseName(tool.toolName) === "Bash" || tool.kind === "execute" || tool.toolKind === "execute"
  );
}

export function commandOf(tool: ToolFacts): string | undefined {
  if (!isShell(tool)) return undefined;
  const command = record(tool.rawInput)?.command;
  return typeof command === "string" ? command : undefined;
}

export function writesOf(tool: ToolFacts): Write[] {
  const writes: Write[] = [];
  for (const c of tool.content ?? []) {
    if (c.type === "diff") writes.push({ path: c.path, text: c.newText });
  }
  const name = baseName(tool.toolName);
  if (tool.kind === "edit" || (name !== undefined && WRITE_TOOLS.has(name))) {
    const input = record(tool.rawInput);
    const entries = Array.isArray(input?.edits) ? [input, ...input.edits] : [input];
    for (const entry of entries) {
      const e = record(entry);
      const path = str(e?.file_path) ?? str(e?.notebook_path);
      if (path === undefined) continue;
      const text = str(e?.new_string) ?? str(e?.content) ?? str(e?.new_source);
      const known = writes.find((w) => w.path === path);
      if (!known) writes.push(text === undefined ? { path } : { path, text });
      else if (known.text === undefined && text !== undefined) known.text = text;
    }
  }
  return writes;
}

/** Merges a tool call's fields as they arrive across `tool_call` and its updates. */
export function mergeFacts(base: ToolFacts | undefined, fields: ToolFields): ToolFacts {
  const next: ToolFacts = { ...base };
  if (fields.toolName !== undefined) next.toolName = fields.toolName;
  if (fields.kind !== undefined) next.kind = fields.kind;
  if (fields.rawInput !== undefined) next.rawInput = fields.rawInput;
  if (fields.content !== undefined) next.content = fields.content;
  return next;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
