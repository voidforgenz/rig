import { describe, expect, spyOn, test } from "bun:test";
import * as diff from "diff";
import type { TranscriptItem } from "../../../../src/state/transcript.ts";
import { initialTranscript } from "../../../../src/state/transcript.ts";
import { changeNames } from "../../../../src/ui/panel/sections/changes.tsx";
import {
  diffCounts,
  earlierTurns,
  fileChanges,
} from "../../../../src/ui/transcript/session-log.ts";
import { turnNumber } from "../../../../src/ui/transcript/turns.ts";

const edit = (
  key: string,
  path: string,
  oldText: string | null,
  newText: string,
  status: "completed" | "failed" = "completed",
): TranscriptItem => ({
  kind: "tool",
  key,
  toolCallId: key,
  title: "Edit",
  status,
  content: [{ type: "diff", path, oldText, newText }],
});

function build(items: TranscriptItem[]) {
  return {
    ...initialTranscript("s"),
    items,
    index: Object.fromEntries(items.map((it, i) => [it.key, i])),
  };
}

describe("diffCounts", () => {
  test("counts added and removed lines across diff contents, skipping other content", () => {
    expect(
      diffCounts([
        { type: "diff", path: "a.ts", oldText: "a\nb\n", newText: "a\nc\nd\n" },
        { type: "text", text: "ignored" },
      ]),
    ).toEqual({ added: 2, removed: 1 });
  });

  test("a new file has only additions", () => {
    expect(diffCounts([{ type: "diff", path: "a.ts", oldText: null, newText: "x\ny\n" }])).toEqual({
      added: 2,
      removed: 0,
    });
  });
});

describe("fileChanges", () => {
  test("most lines first, ties by path", () => {
    const tr = build([
      edit("t1", "c.ts", null, "one\n"),
      edit("t2", "b.ts", null, "one\n"),
      edit("t3", "a.ts", null, "one\ntwo\n"),
    ]);
    expect(fileChanges(tr).map((f) => f.path)).toEqual(["a.ts", "b.ts", "c.ts"]);
  });

  test("the brief's case: +3 -1 and +2 -0 sum to +5 -1", () => {
    const tr = build([
      edit("t1", "a.ts", "a\nb\n", "a\nx\ny\nz\n"),
      edit("t2", "a.ts", "k\n", "k\nm\nn\n"),
      edit("t3", "b.ts", "a\n", "b\n", "failed"),
    ]);
    expect(fileChanges(tr)).toEqual([{ path: "a.ts", added: 5, removed: 1 }]);
  });

  test("a tool's diffs are counted once across transcripts that share the item", () => {
    const a = edit("c1", "a.ts", "a\n", "b\n");
    const b = edit("c2", "b.ts", null, "x\ny\n");
    const first = build([a, b]);
    const next = build([a, b, { kind: "agent", key: "g1", text: "a streamed chunk" }]);
    const spy = spyOn(diff, "diffLines");
    try {
      const before = fileChanges(first);
      expect(fileChanges(next)).toEqual(before);
      expect(before).toEqual([
        { path: "a.ts", added: 1, removed: 1 },
        { path: "b.ts", added: 2, removed: 0 },
      ]);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("changeNames", () => {
  test("distinct basenames give the basename", () => {
    expect(changeNames(["src/ui/app.tsx", "src/ui/panel.tsx"])).toEqual(["app.tsx", "panel.tsx"]);
  });

  test("a shared basename adds the parent dir", () => {
    expect(changeNames(["src/ui/app.tsx", "src/app/app.tsx", "a.ts"])).toEqual([
      "ui/app.tsx",
      "app/app.tsx",
      "a.ts",
    ]);
  });
});

describe("earlierTurns", () => {
  test("sent prompts in order from 1, first line only, (image) when empty, last is current", () => {
    const tr = build([
      { kind: "user", key: "u1", text: "fix it\nplease" },
      { kind: "agent", key: "a1", text: "ok" },
      { kind: "user", key: "u2", text: "later", queued: true },
      {
        kind: "user",
        key: "u3",
        text: "",
        images: [{ id: "i", name: "i.png", mimeType: "image/png", width: 1, height: 1 }],
      },
    ]);
    expect(earlierTurns(tr)).toEqual([
      { key: "u1", n: 1, text: "fix it", current: false },
      { key: "u3", n: 2, text: "(image)", current: true },
    ]);
    expect(earlierTurns(tr).length).toBe(turnNumber(tr));
  });

  test("prompt text is sanitised, and the first non-empty line is used", () => {
    const tr = build([
      { kind: "user", key: "u1", text: "\x1b[31mred\x1b[0m alert" },
      { kind: "user", key: "u2", text: "\n\nhello\nworld" },
    ]);
    expect(earlierTurns(tr).map((r) => r.text)).toEqual(["red alert", "hello"]);
  });

  test("no prompts gives no rows", () => {
    expect(earlierTurns(build([]))).toEqual([]);
  });
});

describe("changeNames on Windows", () => {
  test("basenames split on both separators", () => {
    expect(
      changeNames(["src\\ui\\app.tsx", "src/ui\\panel.tsx", "C:\\repo\\a.ts"], "win32"),
    ).toEqual(["app.tsx", "panel.tsx", "a.ts"]);
  });

  test("a shared basename adds the parent dir, its separator kept", () => {
    expect(
      changeNames(["src\\ui\\app.tsx", "src/app/app.tsx", "C:\\x\\My Files\\app.tsx"], "win32"),
    ).toEqual(["ui\\app.tsx", "app/app.tsx", "My Files\\app.tsx"]);
  });

  test("on posix a backslash is part of the name", () => {
    expect(changeNames(["a\\app.tsx", "b\\app.tsx"], "darwin")).toEqual([
      "a\\app.tsx",
      "b\\app.tsx",
    ]);
  });
});
