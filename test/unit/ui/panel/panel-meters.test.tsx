import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../../src/state/events.ts";
import { mountApp, SID } from "../../../support/ui.tsx";

const OPEN = { panelWidth: 58, tickerWidth: 26, collapsed: [] };

const prompt = (text: string): RigEventBody => ({ type: "user_prompt", sessionId: SID, text });
const bash = (id: string, command: string): RigEventBody => ({
  type: "tool_call",
  sessionId: SID,
  toolCallId: id,
  toolName: "Bash",
  kind: "execute",
  title: command,
  status: "completed",
  rawInput: { command },
});
const edit = (id: string, path: string): RigEventBody => ({
  type: "tool_call",
  sessionId: SID,
  toolCallId: id,
  toolName: "Edit",
  kind: "edit",
  title: `Edit ${path}`,
  status: "completed",
  rawInput: { file_path: path, old_string: "a", new_string: "b" },
});

/** The panel's rows (the right-most 58 columns at 120 wide). */
const panelRows = (frame: string) => frame.split("\n").map((l) => l.slice(-57));

describe("RISK", () => {
  test("RISK counts per rule with each rule's own subject line", async () => {
    const { frame } = await mountApp({
      layout: OPEN,
      height: 70,
      events: [
        prompt("go"),
        bash("t1", "rm -rf dist"),
        bash("t2", "rm -rf build"),
        edit("e1", "package.json"),
      ],
    });
    const rows = panelRows(await frame());
    expect(rows.find((l) => l.includes("✕ Deletes files"))).toMatch(/Deletes files\s+2\s/);
    expect(rows.find((l) => l.includes("▲ Changes dependencies"))).toMatch(
      /Changes dependencies\s+1\s/,
    );
    const bare = rows.map((l) => l.replace(/[│█▀▄]/g, "").trim());
    expect(bare).toContain("rm -rf build");
    expect(bare).toContain("package.json");
    expect(rows.join("\n")).toMatch(/risk[ ╱]+2 deletes {2}1 warning/);
  });
});

describe("AGENTS", () => {
  test("AGENTS rows carry a lane; summary counts running", async () => {
    const { frame } = await mountApp({
      layout: OPEN,
      height: 50,
      events: [
        {
          type: "subagent",
          sessionId: SID,
          childSessionId: "c1",
          title: "find usages",
          agentType: "explore",
          state: "running",
        },
      ],
    });
    const rows = panelRows(await frame());
    expect(rows.find((l) => l.includes("agents"))).toContain("1 running");
    expect(rows.find((l) => l.includes("explore"))).toMatch(/▰{10}/);
  });
});

/** The body rows under the band named `name`: the rows after its blank line, up to the next. */
const bodyOf = (rows: string[], name: string) => {
  const at = rows.findIndex((l) => new RegExp(`│ +[▸▾] ${name} [ ╱]`).test(l));
  const blank = (l: string | undefined) => (l ?? "").replace("│", "").trim() === "";
  const body: string[] = [];
  for (let i = at + 2; i < rows.length && !blank(rows[i]); i++) body.push(rows[i] ?? "");
  return body;
};

describe("empty states", () => {
  test("each empty section is one caption row; HEALTH lists its six checks", async () => {
    const { openSections } = await mountApp({
      layout: OPEN,
      height: 70,
      width: 200,
      noRunner: true,
    });
    // Empty and all-clear sections fold on their own: open them, bottom up.
    const all = ["notes", "observer", "assumptions", "agents", "risk", "earlier", "changes"];
    const rows = (await openSections(...all, "health")).split("\n").map((l) => l.slice(-58));
    const empty: Record<string, string> = {
      changes: "files Claude edits land here",
      earlier: "your prompts stack up here",
      agents: "subagents run in these lanes",
      assumptions: "unconfirmed assumptions queue here",
      observer: "observer off",
      notes: "no notes yet · /notes to add",
    };
    for (const [name, text] of Object.entries(empty)) {
      const body = bodyOf(rows, name);
      expect(body).toHaveLength(1);
      expect(body[0]).toContain(text);
    }
    const health = bodyOf(rows, "health");
    expect(health).toHaveLength(6);
    ["claude", "account", "config", "git", "runner", "notes.md"].forEach((name, i) => {
      expect(health[i]).toMatch(new RegExp(`[✓▲✗◌] ${name.replace(".", "\\.")} `));
    });
    expect(health[4]).toContain("✓ runner    off");
    expect(health.join("\n")).not.toContain("No turns yet");
    expect(rows.find((l) => /│ +[▸▾] health/.test(l))).toMatch(/\d\/6 ok/);
    expect(rows.find((l) => /│ +[▸▾] risk/.test(l))).toContain("clean");
    expect(bodyOf(rows, "risk").map((l) => l.replace("│", "").trim())).toEqual([
      "✓ Deletes files",
      "✓ Sensitive area",
      "✓ Writes outside acme-api/",
      "✓ Changes dependencies",
    ]);
  });
});
