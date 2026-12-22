import { describe, expect, test } from "bun:test";
import { CONTEXT_PROMPT, parseContextReply } from "../../../src/state/context-report.ts";
import { type FixtureName, translateFixture } from "../../support/fixtures.ts";

/** The `/context` reply chunks of a fixture, in order. */
function reportChunks(name: FixtureName): string[] {
  const chunks: string[] = [];
  for (const e of translateFixture(name)) {
    if (e.type === "message_chunk" && e.role === "agent" && e.text.startsWith("## Context Usage"))
      chunks.push(e.text);
  }
  return chunks;
}

const TABLE = (rows: string[]) =>
  [
    "## Context Usage",
    "",
    "**Model:** claude-opus-5-5  ",
    "**Tokens:** 84.4k / 1m (8%)",
    "",
    "### Estimated usage by category",
    "",
    "| Category | Tokens | Percentage |",
    "|----------|--------|------------|",
    ...rows.map((r) => `| ${r} | 0.1% |`),
  ].join("\n");

describe("parseContextReply", () => {
  test("the prompt is /context", () => {
    expect(CONTEXT_PROMPT).toBe("/context");
  });

  test("the recorded reply groups the six context types", () => {
    expect(parseContextReply(reportChunks("context-reply")[0] ?? "")).toEqual({
      model: "claude-opus-5-5",
      used: 66000,
      size: 1_000_000,
      groups: {
        messages: 25300,
        system: 4500,
        tools: 21000,
        memory: 4100,
        skills: 11000,
        buffer: 33000,
      },
    });
  });

  test("the resumed session reads 84.4k used", () => {
    const report = parseContextReply(reportChunks("context-resume")[0] ?? "");
    expect(report?.used).toBe(84400);
    expect(report?.size).toBe(1_000_000);
    expect(report?.groups.messages).toBe(42900);
  });

  test("each fixture's /context turn is two agent chunks and no usage event", () => {
    for (const name of ["context-reply", "context-resume"] as const) {
      expect(reportChunks(name)).toHaveLength(2);
      const events = translateFixture(name);
      const first = events.findIndex(
        (e) => e.type === "message_chunk" && e.text.startsWith("## Context Usage"),
      );
      expect(first).toBeGreaterThan(-1);
      const end = events.findIndex((e, i) => i > first && e.type === "turn_end");
      expect(end).toBeGreaterThan(first);
      expect(events.slice(first, end).some((e) => e.type === "usage")).toBe(false);
    }
  });

  test("the two duplicate chunks parse the same", () => {
    const [a, b] = reportChunks("context-reply");
    expect(parseContextReply(a ?? "")).toEqual(parseContextReply(b ?? ""));
  });

  test("parses k, m, < 20, ~340 and plain integers", () => {
    const report = parseContextReply(
      TABLE([
        "Messages | 2.5k",
        "System prompt | 1m",
        "System tools | < 20",
        "MCP tools | ~340",
        "Memory files | 66k",
        "Skills | 191.8k",
        "Autocompact buffer | 120",
      ]),
    );
    expect(report?.groups).toEqual({
      messages: 2500,
      system: 1_000_000,
      tools: 340,
      memory: 66000,
      skills: 191800,
      buffer: 120,
    });
  });

  test("missing rows count 0; unknown, deferred and free-space rows are ignored", () => {
    const report = parseContextReply(
      TABLE([
        "Messages | 1k",
        "Something new | 9k",
        "MCP tools (deferred) | 191.8k",
        "System tools (deferred) | 24k",
        "Free space | 901k",
      ]),
    );
    expect(report?.groups).toEqual({
      messages: 1000,
      system: 0,
      tools: 0,
      memory: 0,
      skills: 0,
      buffer: 0,
    });
  });

  test("custom agents join skills; MCP rows join system and tools", () => {
    const report = parseContextReply(
      TABLE([
        "System prompt | 1k",
        "MCP server instructions | 2k",
        "System tools | 3k",
        "MCP tools | 4k",
        "Skills | 5k",
        "Custom agents | 6k",
      ]),
    );
    expect(report?.groups).toMatchObject({ system: 3000, tools: 7000, skills: 11000 });
  });

  test("a full reply with sections after the table parses the same", () => {
    const full = `${TABLE(["Messages | 1k"])}\n\n### MCP Tools\n\n| Tool | Tokens |\n|---|---|\n| a | 5 |\n\n### Skills\n\n| Skill | Tokens |\n|---|---|\n| b | 7 |\n`;
    expect(parseContextReply(full)?.groups.messages).toBe(1000);
    expect(parseContextReply(full)?.groups.skills).toBe(0);
  });

  test("the model is optional", () => {
    const text = TABLE(["Messages | 1k"]).replace(/\*\*Model:\*\*.*\n/, "");
    const report = parseContextReply(text);
    expect(report?.model).toBeUndefined();
    expect(report?.used).toBe(84400);
  });

  test("text that is not a report, or has no Tokens line, is undefined", () => {
    expect(parseContextReply("Hi.")).toBeUndefined();
    expect(parseContextReply("")).toBeUndefined();
    expect(parseContextReply("**Tokens:** 84.4k / 1m (8%)")).toBeUndefined();
    expect(parseContextReply("## Context Usage\n\n**Model:** x\n")).toBeUndefined();
    expect(parseContextReply("## Context Usage\n\n**Tokens:** lots\n")).toBeUndefined();
  });
});
