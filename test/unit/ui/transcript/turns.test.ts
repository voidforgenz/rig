import { describe, expect, test } from "bun:test";
import type { TranscriptItem } from "../../../../src/state/transcript.ts";
import { initialTranscript } from "../../../../src/state/transcript.ts";
import { sessionStart, turnNumber, turnSummary } from "../../../../src/ui/transcript/turns.ts";

const edit = (
  key: string,
  path: string,
  status: "completed" | "failed" = "completed",
): TranscriptItem => ({
  kind: "tool",
  key,
  toolCallId: key,
  title: "Edit",
  status,
  content: [{ type: "diff", path, oldText: "a", newText: "b" }],
});

function build(items: TranscriptItem[], times: Record<string, { startedAt: number }> = {}) {
  return {
    ...initialTranscript("s"),
    items,
    index: Object.fromEntries(items.map((it, i) => [it.key, i])),
    times,
  };
}

const finished = build(
  [
    { kind: "user", key: "u1", text: "go" },
    edit("tool:a", "src/a.ts"),
    { kind: "agent", key: "a1", text: "working" },
    edit("tool:b", "src/a.ts"),
    edit("tool:c", "src/b.ts"),
    { kind: "agent", key: "a2", text: "done" },
    { kind: "turn_end", key: "t1", stopReason: "end_turn" },
    { kind: "user", key: "u2", text: "next" },
    { kind: "agent", key: "a3", text: "on it" },
  ],
  { u1: { startedAt: 1000 }, t1: { startedAt: 65_000 } },
);

describe("turnSummary", () => {
  test("counts distinct changed files and carries the turn's start and end", () => {
    expect(turnSummary(finished, "t1")).toEqual({ startedAt: 1000, endedAt: 65_000, files: 2 });
  });

  test("a failed tool's diff is not counted", () => {
    const tr = build([
      { kind: "user", key: "u", text: "go" },
      edit("tool:a", "src/a.ts"),
      edit("tool:x", "src/x.ts", "failed"),
      { kind: "turn_end", key: "t", stopReason: "end_turn" },
    ]);
    expect(turnSummary(tr, "t").files).toBe(1);
  });

  test("a turn with a second prompt counts from the first", () => {
    const tr = build(
      [
        { kind: "user", key: "u1", text: "go" },
        edit("tool:a", "src/a.ts"),
        { kind: "user", key: "u2", text: "also", midTurn: true },
        edit("tool:b", "src/b.ts"),
        { kind: "turn_end", key: "t", stopReason: "end_turn", startKey: "u1" },
      ],
      { u1: { startedAt: 1000 }, u2: { startedAt: 5000 }, t: { startedAt: 9000 } },
    );
    expect(turnSummary(tr, "t")).toEqual({ startedAt: 1000, endedAt: 9000, files: 2 });
  });

  test("a turn with no stamps has no times", () => {
    expect(
      turnSummary(build([{ kind: "turn_end", key: "t", stopReason: "end_turn" }]), "t"),
    ).toEqual({ files: 0 });
  });
});

describe("turnNumber and sessionStart", () => {
  const sent = build(
    [
      { kind: "user", key: "u1", text: "go" },
      { kind: "turn_end", key: "t1", stopReason: "end_turn" },
      {
        kind: "user",
        key: "u2",
        text: "",
        images: [{ id: "i", name: "a.png", mimeType: "image/png", width: 1, height: 1 }],
      },
      { kind: "user", key: "u3", text: "later", queued: true },
    ],
    { u1: { startedAt: 1000 }, u2: { startedAt: 5000 } },
  );

  test("counts sent prompts, image-only included, queued excluded", () => {
    expect(turnNumber(sent)).toBe(2);
    expect(turnNumber(build([]))).toBe(0);
  });

  test("sessionStart is the first sent prompt's start", () => {
    expect(sessionStart(sent)).toBe(1000);
    expect(sessionStart(build([{ kind: "user", key: "q", text: "x", queued: true }]))).toBe(
      undefined,
    );
  });
});
