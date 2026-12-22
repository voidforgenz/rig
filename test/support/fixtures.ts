import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  translateElicitation,
  translateExtNotification,
  translatePermissionRequest,
  translatePromptResult,
  translateSessionSetup,
  translateSessionUpdate,
} from "../../src/acp/claude-meta.ts";
import type { RigEventBody } from "../../src/state/events.ts";

export interface FixtureRecord {
  t: number;
  kind: string;
  data: unknown;
}

/** Recorded against claude-agent-acp 0.99.1; the scenario tests pin values from these. */
export const FIXTURE_NAMES = [
  "cancel",
  "compact",
  "context-reply",
  "context-resume",
  "local-profile",
  "normal-turn",
  "plan-and-permissions",
  "question",
  "question-multiselect",
  "resume-replay",
  "session-list",
  "subagents",
] as const;

/** Recorded against claude-agent-acp 0.116.0 (Claude Code 2.1.337): the shape check after the upgrade. */
export const ADAPTER_0116_FIXTURES = [
  "adapter-0116-turn",
  "adapter-0116-tools",
  "adapter-0116-question",
  "adapter-0116-subagent",
  "adapter-0116-load",
] as const;

export type FixtureName = (typeof FIXTURE_NAMES)[number] | (typeof ADAPTER_0116_FIXTURES)[number];

export function loadFixture(name: FixtureName): FixtureRecord[] {
  const text = readFileSync(join(import.meta.dir, "..", "fixtures", `${name}.jsonl`), "utf8");
  return text
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as FixtureRecord);
}

/**
 * Runs a recorded session through the translator the way the client will: inbound traffic only.
 * `prompt_result` and `load` responses carry no session id, so the last known one is used.
 */
export function translateFixture(name: FixtureName): RigEventBody[] {
  const events: RigEventBody[] = [];
  let sessionId = "";
  for (const { kind, data } of loadFixture(name)) {
    const d = data as Record<string, unknown>;
    switch (kind) {
      case "new":
      case "load":
        if (typeof d.sessionId === "string") sessionId = d.sessionId;
        events.push(...translateSessionSetup(sessionId, data));
        break;
      case "update":
        if (!sessionId && typeof d.sessionId === "string") sessionId = d.sessionId;
        events.push(...translateSessionUpdate(data));
        break;
      case "permission":
        events.push(...translatePermissionRequest(data));
        break;
      case "elicitation":
        events.push(...translateElicitation(data));
        break;
      case "prompt_result":
        events.push(...translatePromptResult(sessionId, data));
        break;
      case "unhandled_notification":
        events.push(...translateExtNotification(d.method as string, d.params));
        break;
    }
  }
  return events;
}
