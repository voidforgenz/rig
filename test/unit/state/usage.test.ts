import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseUsageReply } from "../../../src/state/usage.ts";

/** The recorded `/usage` reply: the one agent_message_chunk of the first turn. */
function recordedReply(): string {
  const lines = readFileSync(
    join(import.meta.dir, "..", "..", "fixtures", "usage-reply.jsonl"),
    "utf8",
  )
    .split("\n")
    .filter((l) => l.trim() !== "");
  for (const line of lines) {
    const update = (
      JSON.parse(line) as {
        data?: { update?: { sessionUpdate?: string; content?: { text?: string } } };
      }
    ).data?.update;
    const text = update?.content?.text;
    if (update?.sessionUpdate === "agent_message_chunk" && text?.startsWith("## Usage"))
      return text;
  }
  throw new Error("no usage reply in fixture");
}

describe("parseUsageReply", () => {
  test("the recorded reply gives the week and one model, no 5-hour window", () => {
    expect(parseUsageReply(recordedReply())).toEqual({
      week: { percent: 40, resets: "Nov 17 at 4:00 AM GMT+9" },
      models: [{ name: "Fable", percent: 30, resets: "Nov 17 at 3:59 AM GMT+9" }],
      available: true,
    });
  });

  test("a hand-built reply with a 5-hour line, decimals and fallback labels", () => {
    const md = [
      "## Usage",
      "",
      "### Limits",
      "",
      "**5-hour limit** — **12.5%** · Resets 3:00 PM GMT+9",
      "",
      "`██░░░░░░░░░░░░░░░░░░`",
      "",
      "**Weekly · all models** — **40%**",
      "",
      "`████████░░░░░░░░░░░░`",
      "",
      "**Weekly · Opus** — **7%** · Resets Nov 17 at 4:00 AM GMT+9",
      "",
      "---",
      "",
      "### This session",
    ].join("\n");
    expect(parseUsageReply(md)).toEqual({
      fiveHour: { percent: 12.5, resets: "3:00 PM GMT+9" },
      week: { percent: 40 },
      models: [{ name: "Opus", percent: 7, resets: "Nov 17 at 4:00 AM GMT+9" }],
      available: true,
    });
  });

  test("a reply without a Limits block is unavailable", () => {
    expect(
      parseUsageReply("## Usage\n\n> Claude pro subscription usage\n\n---\n\n### This session"),
    ).toEqual({
      models: [],
      available: false,
    });
  });

  test("unrelated text gives undefined", () => {
    expect(parseUsageReply("Hi. What do you want to work on?")).toBeUndefined();
  });

  test("a malformed percent line is skipped, not thrown", () => {
    const md =
      "## Usage\n\n### Limits\n\n**Weekly · all models** — **abc%**\n\n**Weekly · Fable** — **29%**\n";
    expect(parseUsageReply(md)).toEqual({
      models: [{ name: "Fable", percent: 29 }],
      available: true,
    });
  });

  test("a Limits block with no parsable line is unavailable", () => {
    expect(parseUsageReply("## Usage\n\n### Limits\n\n**Weekly · all models** — **x%**\n")).toEqual(
      {
        models: [],
        available: false,
      },
    );
  });

  test("lines after the Limits block are not read as limits", () => {
    const md =
      "## Usage\n\n### Limits\n\n**Weekly · all models** — **39%**\n\n---\n\n**Weekly · Fable** — **5%**\n";
    expect(parseUsageReply(md)?.models).toEqual([]);
  });
});
