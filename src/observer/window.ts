import { ASSUMPTION_LINE } from "../state/assumptions.ts";
/**
 * The observer's input: the last K items of the tab's log as one line each, tagged
 * with the stable ACP ids (agent message ids, toolCallIds, child session ids) the observer must
 * cite. Ids are stable across resume replay, so saved citations still resolve.
 * Chunks and tool updates merge into their item; everything is plain text (escapes stripped).
 */
import type { RigEvent } from "../state/events.ts";
import { sanitize, toPlainText } from "../text/sanitize.ts";

export interface WindowOptions {
  maxItems?: number;
  maxChars?: number;
  lineChars?: number;
}

export const WINDOW_DEFAULTS = { maxItems: 60, maxChars: 6000, lineChars: 300 } as const;
const OUTPUT_CHARS = 120;

export interface ObserverWindow {
  /** The latest thing the user asked (live prompt or replayed user message). */
  prompt?: string;
  lines: string[];
  /** Ids cited by the kept lines, in order. */
  ids: Set<string>;
  /** Subagent session ids in the kept lines, for `summaries`. */
  children: string[];
  /** Paths named by tool titles and commands, for the routing veto. */
  paths: string[];
}

interface Item {
  id?: string;
  render(): string;
  child?: string;
  paths?(): string[];
}

export function buildWindow(
  events: readonly RigEvent[],
  mainSessionId: string,
  opts: WindowOptions = {},
): ObserverWindow {
  const { maxItems, maxChars, lineChars } = { ...WINDOW_DEFAULTS, ...opts };
  let items: Item[] = [];
  let byKey = new Map<string, Item & { text: string[] }>();
  let prompt: string | undefined;
  let userKey: string | undefined;

  /** `(in <child>) ` for a subagent's own items. */
  const scope = (sessionId: string) => (sessionId === mainSessionId ? "" : `(in ${sessionId}) `);
  const add = (key: string, item: Item & { text: string[] }) => {
    byKey.set(key, item);
    items.push(item);
  };

  const withdrawn = new Set(events.flatMap((e) => (e.type === "prompt_withdrawn" ? [e.key] : [])));
  for (const e of events) {
    switch (e.type) {
      case "session_reset":
        if (e.sessionId === mainSessionId) {
          items = [];
          byKey = new Map();
          prompt = undefined;
        }
        break;
      case "user_prompt":
        if (e.sessionId === mainSessionId && !withdrawn.has(`e${e.queuedSeq ?? e.seq}`)) {
          prompt = e.text;
        }
        break;
      case "message_chunk": {
        if (e.role === "user") {
          if (e.sessionId !== mainSessionId) break;
          const key = e.messageId ?? `u${e.seq}`;
          prompt = key === userKey ? `${prompt ?? ""}${e.text}` : e.text;
          userKey = key;
          break;
        }
        const key = `m:${e.messageId ?? e.seq}`;
        const known = byKey.get(key);
        if (known) {
          known.text.push(e.text);
          break;
        }
        const label = e.role === "thought" ? "thinking" : "agent";
        const head = `${e.messageId ? `[${e.messageId}] ` : ""}${scope(e.sessionId)}${label}: `;
        const text = [e.text];
        add(key, {
          ...(e.messageId ? { id: e.messageId } : {}),
          text,
          // The agent's own `Assumption:` lines are recorded already; models repeat them if shown.
          render: () =>
            head +
            text
              .join("")
              .split("\n")
              .filter((line) => !ASSUMPTION_LINE.test(line))
              .join("\n"),
        });
        break;
      }
      case "tool_call":
      case "tool_call_update": {
        const key = `t:${e.toolCallId}`;
        let tool = byKey.get(key) as (Item & { text: string[]; fields: ToolLine }) | undefined;
        if (!tool) {
          const fields: ToolLine = {};
          const id = e.toolCallId;
          tool = {
            id,
            text: [],
            fields,
            render: () => toolLine(id, fields, scope(e.sessionId)),
            paths: () =>
              `${fields.title ?? ""} ${fields.command ?? ""}`
                .split(/\s+/)
                .filter((word) => word.includes("/")),
          };
          add(key, tool);
        }
        const f = tool.fields;
        if (e.title !== undefined) f.title = e.title;
        if (e.status !== undefined) f.status = e.status;
        const command = (e.rawInput as { command?: unknown } | undefined)?.command;
        if (typeof command === "string") f.command = command;
        const out = e.content?.find((c) => c.type === "text");
        if (out?.type === "text") f.output = out.text;
        break;
      }
      case "subagent": {
        const key = `s:${e.childSessionId}`;
        let sub = byKey.get(key) as (Item & { text: string[]; fields: SubLine }) | undefined;
        if (!sub) {
          const fields: SubLine = { state: "running" };
          const id = e.childSessionId;
          sub = { id, child: id, text: [], fields, render: () => subLine(id, fields) };
          add(key, sub);
        }
        const f = sub.fields;
        if (e.agentType !== undefined) f.agentType = e.agentType;
        if (e.title !== undefined) f.title = e.title;
        f.state =
          e.state === "running"
            ? "running"
            : e.stopReason === undefined || e.stopReason === "end_turn"
              ? "done"
              : (e.stopReason ?? "stopped");
        break;
      }
      default:
        break;
    }
  }

  const cap = (line: string) => {
    const plain = toPlainText(sanitize(line)).replace(/\s+/g, " ").trim();
    return plain.length <= lineChars ? plain : `${plain.slice(0, lineChars - 1)}…`;
  };
  const recent = items.slice(-maxItems).map((item) => ({ item, line: cap(item.render()) }));
  let total = recent.reduce((n, r) => n + r.line.length + 1, -1);
  while (recent.length > 0 && total > maxChars) {
    total -= (recent.shift()?.line.length ?? 0) + 1;
  }

  const ids = new Set<string>();
  for (const { item } of recent) if (item.id) ids.add(item.id);
  const children = recent.flatMap(({ item }) => (item.child ? [item.child] : []));
  const paths = recent.flatMap(({ item }) => item.paths?.() ?? []);
  const window: ObserverWindow = { lines: recent.map((r) => r.line), ids, children, paths };
  return prompt === undefined ? window : { ...window, prompt: cap(prompt) };
}

interface ToolLine {
  title?: string;
  status?: string;
  command?: string;
  output?: string;
}

function toolLine(id: string, f: ToolLine, scope: string): string {
  const status = f.status ? ` (${f.status})` : "";
  const command = f.command ? `: $ ${f.command}` : "";
  const output =
    f.status === "failed" && f.output
      ? ` → ${f.output.replace(/\s+/g, " ").slice(0, OUTPUT_CHARS)}`
      : "";
  return `[${id}] ${scope}tool ${f.title ?? "tool"}${status}${command}${output}`;
}

interface SubLine {
  agentType?: string;
  title?: string;
  state: string;
}

function subLine(id: string, f: SubLine): string {
  const title = f.title ? ` "${f.title}"` : "";
  return `[${id}] subagent ${f.agentType ?? "agent"}${title}: ${f.state}`;
}
