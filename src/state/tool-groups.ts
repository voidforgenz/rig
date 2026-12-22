import type { TranscriptItem, TranscriptState } from "./transcript.ts";

/** A turn's consecutive tool calls (and the thoughts between them), folded into one row. */
export interface ToolGroup {
  /** The first member's key; names the group for opening it. */
  key: string;
  /** Tool and thought keys, in order. Permissions merged into a tool belong to it. */
  members: string[];
  /** Members that never fold: a tool waiting on a permission, or a failed tool. */
  attention: string[];
  /** A folded tool is still running. */
  running: boolean;
  startedAt?: number;
  endedAt?: number;
}

export interface ToolGroups {
  groups: ToolGroup[];
  /** Member key -> its group's key. */
  groupOf: Record<string, string>;
}

type Tool = Extract<TranscriptItem, { kind: "tool" }>;

const live = (status: string) => status === "pending" || status === "in_progress";

/**
 * A group is a maximal run of two or more tool calls with nothing but thoughts between them.
 * A user or agent message, a question, a plan approval or any other row ends the run.
 */
export function groupTools(tr: TranscriptState): ToolGroups {
  const groups: ToolGroup[] = [];
  const groupOf: Record<string, string> = {};
  let run: Tool[] = [];
  let members: string[] = [];
  /** Thoughts since the last tool: members only if another tool follows. */
  let thoughts: string[] = [];

  const pendingPermission = (tool: Tool) => {
    const at = tr.index[`permission:${tool.toolCallId}`];
    const p = at === undefined ? undefined : tr.items[at];
    return p?.kind === "permission" && !p.outcome;
  };
  const standsIn = (tool: Tool) => {
    const at = tr.index[`permission:${tool.toolCallId}`];
    const p = at === undefined ? undefined : tr.items[at];
    return (
      tr.index[`question:${tool.toolCallId}`] !== undefined ||
      (p?.kind === "permission" && p.isPlanApproval)
    );
  };

  const close = () => {
    if (run.length >= 2) {
      const attention = run
        .filter((tool) => tool.status === "failed" || pendingPermission(tool))
        .map((tool) => tool.key);
      const folded = run.filter((tool) => !attention.includes(tool.key));
      const first = members[0] as string;
      const ends = run.map((tool) => tr.times[tool.key]?.endedAt);
      const running = folded.some((tool) => live(tool.status));
      const group: ToolGroup = {
        key: first,
        members,
        attention,
        running,
        ...(tr.times[first]?.startedAt === undefined
          ? {}
          : { startedAt: tr.times[first]?.startedAt as number }),
        ...(running || ends.some((e) => e === undefined)
          ? {}
          : { endedAt: Math.max(...(ends as number[])) }),
      };
      groups.push(group);
      for (const key of members) groupOf[key] = first;
    }
    run = [];
    members = [];
    thoughts = [];
  };

  for (const item of tr.items) {
    if (item.kind === "tool" && !standsIn(item)) {
      members.push(...thoughts, item.key);
      thoughts = [];
      run.push(item);
    } else if (item.kind === "thought" && run.length > 0) {
      thoughts.push(item.key);
    } else if (
      item.kind === "permission" &&
      !item.isPlanApproval &&
      run.length > 0 &&
      tr.index[`tool:${item.toolCallId}`] !== undefined
    ) {
      // Shown on its tool's row, so it neither joins nor ends a run.
    } else {
      close();
    }
  }
  close();
  return { groups, groupOf };
}
