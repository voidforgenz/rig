/**
 * Readable rows for MCP tools. When the adapter titles an MCP call with its raw name
 * (`mcp__github__create_issue`), Rig shows the tool's name and the server's instead.
 */
import { isShell } from "../../detectors/tools.ts";
import { bars } from "../../privacy/redact.ts";
import type { Display } from "../redact-context.ts";

export interface ToolLike {
  title: string;
  toolName?: string;
  /** The ACP tool kind, e.g. `execute`, `read`, `edit`, `search`. */
  toolKind?: string;
}

export interface ToolLabel {
  name: string;
  /** What it was called with, shown muted. */
  detail?: string;
  /**
   * What the detail is, so redacted mode knows what to bar: a query is barred whole under `work`.
   * Labels built now are `other`; rows saved by older versions can be a `path` or a `query`.
   */
  detailKind?: "path" | "query" | "other";
}

/**
 * A title that carries a query: ACP kind `search` (Grep's `grep … "pattern" path`, Glob's
 * `Find \`pattern\``) or `fetch` (`Fetch <url>`, WebSearch's `Search "query"`).
 */
export function isQueryTitle(item: {
  toolKind?: string | undefined;
  toolName?: string | undefined;
}) {
  return (
    item.toolKind === "search" || item.toolKind === "fetch" || QUERY_TOOLS.has(item.toolName ?? "")
  );
}

const QUERY_TOOLS = new Set(["Grep", "Glob", "WebSearch", "WebFetch"]);

/**
 * The label as shown under redacted mode: a shell command or a query title keeps its first word
 * (the rest barred under `work`), a query detail is barred whole under `work` (inside its quotes),
 * anything else goes through `show`.
 */
export function shownLabel(
  item: ToolLike,
  d: Pick<Display, "show" | "command" | "has">,
): { name: string; detail?: string } {
  return shownParts(toolLabel(item), isShell(item) || isQueryTitle(item), d);
}

/** `shownLabel` for a label already built; `command` says the name is a shell command or query title. */
export function shownParts(
  label: ToolLabel,
  command: boolean,
  d: Pick<Display, "show" | "command" | "has">,
): { name: string; detail?: string } {
  const name = command ? d.command(label.name) : d.show(label.name);
  if (label.detail === undefined) return { name };
  if (label.detailKind !== "query" || !d.has("work")) {
    return { name, detail: d.show(label.detail) };
  }
  const quoted = /^"([\s\S]*)"$/.exec(label.detail);
  return {
    name,
    detail: quoted ? `"${bars(d.show(quoted[1] ?? ""))}"` : bars(d.show(label.detail)),
  };
}

function mcpParts(item: ToolLike): { server: string; tool: string } | undefined {
  const m = /^mcp__(.+)__([^_].*)$/.exec(item.toolName ?? "");
  // Only when the adapter fell back to the raw name; a real title wins.
  if (!m || item.title !== item.toolName) return undefined;
  return { server: (m[1] as string).replace(/^plugin_/, ""), tool: m[2] as string };
}

/**
 * A tool title on one row: a multi-line script collapses to its first non-empty line plus
 * ` +N lines` (N = the other non-empty lines). Collapse first, then mask, so a masked word can't
 * leak through the part that is dropped.
 */
export function oneLine(title: string): string {
  const lines = title.split("\n").filter((l) => l.trim() !== "");
  if (lines.length === 0) return "";
  if (!title.includes("\n") && lines.length === 1) return title;
  const [first = "", ...rest] = lines;
  return rest.length
    ? `${first.replace(/\r$/, "")} +${rest.length} lines`
    : first.replace(/\r$/, "");
}

export function toolLabel(item: ToolLike): ToolLabel {
  const mcp = mcpParts(item);
  if (!mcp) return { name: oneLine(item.title) };
  return { name: mcp.tool, detail: mcp.server, detailKind: "other" };
}
