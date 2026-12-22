import { describe, expect, test } from "bun:test";
import { isShell } from "../../../../src/detectors/tools.ts";
import type { RedactState, Switch } from "../../../../src/privacy/redact.ts";
import { shownLabel, shownParts, toolLabel } from "../../../../src/ui/transcript/tool-label.ts";

const SEARCH = "mcp__plugin_example_code__Search";
const tool = (toolName: string, rawInput: unknown) => ({ title: toolName, toolName, rawInput });

describe("tool labels", () => {
  test.each([
    [
      tool(SEARCH, { query: "getToken" }),
      { name: "Search", detail: "example_code", detailKind: "other" as const },
    ],
    [
      tool("mcp__github__create_issue", { title: "x" }),
      { name: "create_issue", detail: "github", detailKind: "other" as const },
    ],
    [{ ...tool("Bash", { command: "ls" }), title: "ls -la" }, { name: "ls -la" }],
    [{ title: "Tool call" }, { name: "Tool call" }],
  ])("%#", (item, label) => {
    expect(toolLabel(item)).toEqual(label);
  });

  test("an adapter title that differs from the tool name is kept", () => {
    expect(toolLabel({ ...tool(SEARCH, {}), title: "Searching src" })).toEqual({
      name: "Searching src",
    });
  });
});

describe("shown labels", () => {
  const display = (state: RedactState) => ({
    show: (s: string) => `<${s}>`,
    command: (s: string) => `$${s}`,
    has: (s: Switch) => state.on && state.switches.includes(s),
  });
  const work = display({ on: true, switches: ["work"] });

  test("a shell is the execute kind or Bash, for detector facts and UI items alike", () => {
    expect(isShell({ toolKind: "execute" })).toBe(true);
    expect(isShell({ kind: "execute" })).toBe(true);
    expect(isShell({ toolName: "mcp__plugin_x__Bash" })).toBe(true);
    expect(isShell({ toolName: "Bash" })).toBe(true);
    expect(isShell({ toolKind: "read", toolName: "Read" })).toBe(false);
  });

  test("a shell name goes through command, others through show", () => {
    const bash = { ...tool("Bash", {}), title: "git push" };
    expect(shownLabel(bash, work)).toEqual({ name: "$git push" });
    expect(shownLabel({ ...tool("Read", {}), title: "Read a.ts" }, work)).toEqual({
      name: "<Read a.ts>",
    });
  });

  test("a query is barred whole under work, inside its quotes; shown otherwise", () => {
    const quoted = { name: "Recall", detail: '"ab c"', detailKind: "query" as const };
    expect(shownParts(quoted, false, work).detail).toBe('"██████"');
    const bare = { name: "Search", detail: "x(", detailKind: "query" as const };
    expect(shownParts(bare, false, work).detail).toBe("████");
    const me = display({ on: true, switches: ["me"] });
    expect(shownParts(quoted, false, me).detail).toBe('<"ab c">');
    const off = display({ on: false, switches: ["work"] });
    expect(shownParts(quoted, false, off).detail).toBe('<"ab c">');
  });

  test("a path detail goes through show", () => {
    const edit = { name: "Edit", detail: "src/a.ts", detailKind: "path" as const };
    expect(shownParts(edit, false, work).detail).toBe("<src/a.ts>");
  });
});
