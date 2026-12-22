import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../../src/state/events.ts";
import { mountApp, SID } from "../../../support/ui.tsx";

/** A delete of a long path once filled the rule's subject with mask bars. */
const SCRATCH =
  "/private/tmp/claude-501/-Users-tess-code-acme/0f1e2d3c-aaaa-bbbb-cccc-1234567890ab/scratchpad/demo";

const events: RigEventBody[] = [
  { type: "user_prompt", sessionId: SID, text: "clean up" },
  {
    type: "tool_call",
    sessionId: SID,
    toolCallId: "t1",
    toolName: "Bash",
    kind: "execute",
    title: "Delete",
    status: "completed",
    rawInput: { command: `rm -rf ${SCRATCH}` },
  },
];

/** The rows between `✕ Deletes files` and the next rule's row, in the panel column. */
function subjectRows(frame: string): string[] {
  const lines = frame.split("\n");
  const at = lines.findIndex((l) => l.includes("Deletes files"));
  const out: string[] = [];
  for (let i = at + 1; i < lines.length && !/Sensitive area/.test(lines[i] ?? ""); i++) {
    out.push((lines[i] ?? "").split("│").at(-1)?.trim() ?? "");
  }
  return out;
}

describe("delete subject under redacted mode", () => {
  test("a long masked path stays on one row and keeps its last folder", async () => {
    const app = await mountApp({
      layout: { panelWidth: 40, tickerWidth: 26, collapsed: [] },
      height: 60,
      events,
      redact: { initial: { on: true, switches: ["me"] } },
    });
    const rows = subjectRows(await app.frame());
    app.setup.renderer.destroy();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatch(/^rm -rf .*demo$/);
    expect(rows.join("\n")).not.toContain("tess");
  });
});
