import { expect, test } from "bun:test";
import { sessionScore } from "../../../src/state/score.ts";
import { initialTranscript, type TranscriptItem } from "../../../src/state/transcript.ts";

const tool = (key: string, status: string): TranscriptItem =>
  ({ kind: "tool", key, status }) as unknown as TranscriptItem;

test("sessionScore counts tool items, failed included, and sums changes", () => {
  const tr = {
    ...initialTranscript("s"),
    items: [
      tool("1", "completed"),
      tool("2", "completed"),
      tool("3", "failed"),
      { kind: "user", key: "u", text: "hi" } as TranscriptItem,
    ],
  };
  const score = sessionScore(tr, [
    { added: 5, removed: 2 },
    { added: 17, removed: 7 },
  ]);
  expect(score).toEqual({ tools: 3, added: 22, removed: 9 });
});
