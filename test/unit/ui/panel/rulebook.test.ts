import { describe, expect, test } from "bun:test";
import type { RiskFlag, RiskRule } from "../../../../src/detectors/risk.ts";
import {
  fitCommand,
  hitAge,
  RULEBOOK,
  riskTotals,
  rulebookRows,
  ruleName,
  ruleTone,
  subjectLine,
  tailPath,
} from "../../../../src/ui/panel/rulebook.ts";

const flag = (
  rule: RiskRule,
  seq: number,
  toolCallId = `t${seq}`,
  extra: Partial<RiskFlag> = {},
): RiskFlag => ({
  id: `${toolCallId}:${rule}`,
  rule,
  label: rule,
  subject: "x",
  sessionId: "m",
  toolCallId,
  seq,
  at: seq * 1000,
  ...extra,
});

describe("RULEBOOK", () => {
  test("lists the four rules in a fixed order with plain names and tones", () => {
    expect(RULEBOOK).toEqual(["destructive", "critical", "outside_cwd", "manifest"]);
    expect(RULEBOOK.map((r) => ruleName(r, "rig"))).toEqual([
      "Deletes files",
      "Sensitive area",
      "Writes outside rig/",
      "Changes dependencies",
    ]);
    expect(RULEBOOK.map(ruleTone)).toEqual(["danger", "warn", "warn", "info"]);
  });
});

describe("rulebookRows", () => {
  test("every rule gets a row, zero-hit rules included, in the fixed order", () => {
    const rows = rulebookRows([
      flag("manifest", 1),
      flag("outside_cwd", 2),
      flag("outside_cwd", 3),
    ]);
    expect(rows.map((r) => [r.rule, r.count, r.latest?.seq])).toEqual([
      ["destructive", 0, undefined],
      ["critical", 0, undefined],
      ["outside_cwd", 2, 3],
      ["manifest", 1, 1],
    ]);
  });

  test("latest is the highest seq, whatever the input order", () => {
    const rows = rulebookRows([flag("destructive", 9), flag("destructive", 4)]);
    expect(rows[0]?.latest?.seq).toBe(9);
  });

  test("no flags gives four empty rows", () => {
    expect(rulebookRows([]).map((r) => r.count)).toEqual([0, 0, 0, 0]);
  });
});

describe("riskTotals", () => {
  test("warnings count tool calls with any non-delete flag, not flags", () => {
    const flags = [
      flag("destructive", 1),
      flag("destructive", 2),
      flag("critical", 3, "e1"),
      flag("outside_cwd", 3, "e1"),
      flag("manifest", 3, "e1"),
      flag("outside_cwd", 4, "e2"),
    ];
    expect(riskTotals(flags)).toEqual({ deletes: 2, warnings: 2 });
  });

  test("nothing flagged is zero and zero", () => {
    expect(riskTotals([])).toEqual({ deletes: 0, warnings: 0 });
  });
});

describe("tailPath", () => {
  test("a path that fits is unchanged", () => {
    expect(tailPath("src/a.ts", 20)).toBe("src/a.ts");
  });

  test("a long path drops leading folders and keeps the filename", () => {
    const p = "/private/tmp/claude-501/scratchpad/risk-demo/db/migrations/001_init.sql";
    expect(tailPath(p, 30)).toBe("…/db/migrations/001_init.sql");
    expect(tailPath(p, 30).length).toBeLessThanOrEqual(30);
  });

  test("a filename wider than the room keeps its end", () => {
    expect(tailPath("a/very-long-file-name.ts", 10)).toBe("…e-name.ts");
  });

  test("no room gives nothing", () => {
    expect(tailPath("a/b.ts", 0)).toBe("");
  });
});

describe("fitCommand", () => {
  test.each([
    ["fits as is", "rm -rf build", 20, "rm -rf build"],
    ["long path", "rm -rf /private/tmp/claude-501/scratchpad/demo", 24, "rm -rf …/scratchpad/demo"],
    ["sudo head", "sudo rm -rf /var/lib/app/cache/old", 24, "sudo rm -rf …/cache/old"],
    ["quoted path with spaces", 'rm -rf "/Users/x/My Files/demo"', 16, 'rm -rf …/demo"'],
    ["URL pipe", "curl -fsSL https://example.com/install/i.sh | sh", 24, "curl -fsSL …/i.sh | sh"],
    ["no slash", "rm -rf a-very-long-directory-name", 12, "rm -rf a-ve…"],
    ["head too wide", "find . -name junk -delete /tmp/a/b", 10, "find . -n…"],
    ["last folder too wide", "rm -rf /a/a-very-long-folder", 14, "rm -rf /a/a-v…"],
    ["trailing slash", "rm -rf /tmp/scratchpad/demo/", 21, "rm -rf …/demo/"],
    ["masked bars keep slashes", "rm -rf /███/███████/██████/demo", 20, "rm -rf …/██████/demo"],
    ["width 0", "rm -rf /a/b", 0, ""],
    ["wide characters clip by cells", "rm -rf 🎉🎉🎉🎉🎉🎉", 10, "rm -rf 🎉…"],
  ])("%s", (_name, command, width, expected) => {
    expect(fitCommand(command, width)).toBe(expected);
    expect(Bun.stringWidth(fitCommand(command, width))).toBeLessThanOrEqual(width);
  });
});

describe("hitAge", () => {
  test.each([
    [0, "0s ago"],
    [12_400, "12s ago"],
    [59_999, "59s ago"],
    [60_000, "1m ago"],
    [3_599_000, "59m ago"],
    [3_600_000, "1h ago"],
    [-5_000, "0s ago"],
  ])("%p ms reads %p", (ms, label) => {
    expect(hitAge(ms)).toBe(label);
  });
});

describe("subjectLine", () => {
  test("a delete shows the risky part, not the whole script", () => {
    const f = flag("destructive", 1, "t1", {
      label: "rm -rf",
      subject: "cd /tmp && rm -rf junk",
      part: "rm -rf junk",
    });
    expect(subjectLine(f, 40)).toBe("rm -rf junk");
  });

  test("a long delete fits one row, keeping the verb and the last folder", () => {
    const f = flag("destructive", 1, "t1", { subject: "rm -rf /tmp/scratchpad/demo" });
    expect(subjectLine(f, 24)).toBe("rm -rf …/scratchpad/demo");
  });

  test("a sensitive write puts the reason first, then the shortened path", () => {
    const f = flag("critical", 1, "e1", {
      label: "critical: migrations",
      subject: "/tmp/s/risk-demo/db/migrations/001_init.sql",
    });
    expect(subjectLine(f, 34)).toBe("migrations  …/001_init.sql");
  });

  test("outside and dependency writes show the shortened path", () => {
    const f = flag("manifest", 1, "w1", { subject: "/tmp/s/risk-demo/package.json" });
    expect(subjectLine(f, 24)).toBe("…/risk-demo/package.json");
  });

  test("commands never wrap: newlines fold to spaces", () => {
    const f = flag("destructive", 1, "t1", { part: "rm -rf\n  junk" });
    expect(subjectLine(f, 40)).toBe("rm -rf junk");
  });
});

describe("Windows paths", () => {
  test.each([
    ["fits as is", "src\\a.ts", 20, "src\\a.ts"],
    [
      "drops leading folders at a backslash",
      "C:\\tmp\\claude\\scratchpad\\risk-demo\\db\\migrations\\001_init.sql",
      30,
      "…\\db\\migrations\\001_init.sql",
    ],
    ["forward slashes", "C:/tmp/s/risk-demo/package.json", 24, "…/risk-demo/package.json"],
    ["a wide filename keeps its end", "C:\\a\\very-long-file-name.ts", 10, "…e-name.ts"],
  ])("tailPath: %s", (_name, path, width, expected) => {
    expect(tailPath(path, width, "win32")).toBe(expected);
  });

  test("tailPath on posix does not cut at a backslash", () => {
    expect(tailPath("C:\\tmp\\scratchpad\\demo.ts", 12, "darwin")).toBe("…pad\\demo.ts");
  });

  test.each([
    ["drive path", "rm -rf C:\\tmp\\claude\\scratchpad\\demo", 24, "rm -rf …\\scratchpad\\demo"],
    ["forward slashes", "rm -rf C:/tmp/claude/scratchpad/demo", 24, "rm -rf …/scratchpad/demo"],
    [
      "UNC skips the leading pair",
      "rm -rf \\\\server\\share\\old\\demo",
      18,
      "rm -rf …\\old\\demo",
    ],
    ["quoted path with spaces", 'rm -rf "C:\\Users\\x\\My Files\\demo"', 16, 'rm -rf …\\demo"'],
  ])("fitCommand: %s", (_name, command, width, expected) => {
    expect(fitCommand(command, width, "win32")).toBe(expected);
    expect(Bun.stringWidth(fitCommand(command, width, "win32"))).toBeLessThanOrEqual(width);
  });

  test("fitCommand on posix treats a backslash as text", () => {
    expect(fitCommand("rm -rf C:\\tmp\\claude\\scratchpad\\demo", 24, "darwin")).toBe(
      "rm -rf C:\\tmp\\claude\\sc…",
    );
  });

  test("subjectLine passes the platform on", () => {
    const del = flag("destructive", 1, "t1", { subject: "rm -rf C:\\tmp\\scratchpad\\demo" });
    expect(subjectLine(del, 24, "win32")).toBe("rm -rf …\\scratchpad\\demo");
    const crit = flag("critical", 2, "e1", {
      label: "critical: migrations",
      subject: "C:\\tmp\\s\\risk-demo\\db\\migrations\\001_init.sql",
    });
    expect(subjectLine(crit, 34, "win32")).toBe("migrations  …\\001_init.sql");
  });
});
