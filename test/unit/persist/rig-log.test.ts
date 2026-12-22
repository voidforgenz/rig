import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createRigLogWriter,
  lastPlan,
  readRigLog,
  readRigLogAsync,
  restoreEvent,
  restoreObserver,
  restorePlan,
  sessionLogPath,
} from "../../../src/persist/rig-log.ts";
import { createEventLog } from "../../../src/state/event-log.ts";
import type { RigEventBody } from "../../../src/state/events.ts";

const root = () => mkdtempSync(join(tmpdir(), "rig-home-"));

const ready = (sessionId = "s1"): RigEventBody => ({
  type: "session_ready",
  sessionId,
  configOptions: [],
});

const request = (toolCallId: string, sessionId = "s1"): RigEventBody => ({
  type: "permission_request",
  sessionId,
  toolCallId,
  title: "rm -rf dist",
  toolName: "Bash",
  content: [],
  options: [
    { optionId: "allow", name: "Allow", kind: "allow_once" },
    { optionId: "reject", name: "Reject", kind: "reject_once" },
  ],
  isPlanApproval: false,
});

const outcome = (toolCallId: string, optionId = "allow"): RigEventBody => ({
  type: "permission_outcome",
  sessionId: "s1",
  toolCallId,
  optionId,
});

const question = (toolCallId: string): RigEventBody => ({
  type: "question",
  sessionId: "s1",
  toolCallId,
  message: "Which one?",
  questions: [],
});

const toolCall = (toolCallId: string, sessionId = "s1", parentToolUseId?: string) =>
  ({
    type: "tool_call",
    sessionId,
    toolCallId,
    title: "Bash",
    ...(parentToolUseId ? { parentToolUseId } : {}),
  }) as RigEventBody;

const chunk: RigEventBody = {
  type: "message_chunk",
  sessionId: "s1",
  role: "agent",
  messageId: "msg_1",
  text: "hi",
};

describe("rig event log writer", () => {
  test("stores only Rig-only events, in one write per batch", async () => {
    const dir = root();
    const log = createEventLog({ now: () => 7 });
    const writes: string[] = [];
    const writer = createRigLogWriter({
      log,
      root: dir,
      intervalMs: 20,
      append: async (_path, text) => void writes.push(text),
    });
    log.appendAll([ready(), chunk, toolCall("toolu_1"), request("toolu_1")]);
    log.append(chunk);
    log.append(outcome("toolu_1"));
    expect(writes).toEqual([]);
    await Bun.sleep(40);
    expect(writes).toHaveLength(1);
    expect((writes[0] as string).trim().split("\n")).toHaveLength(2);
    await writer.dispose();
  });

  test("round trip: what was written reads back the same", async () => {
    const dir = root();
    const log = createEventLog({ now: () => 7 });
    const writer = createRigLogWriter({ log, root: dir });
    const stored = [request("toolu_1"), outcome("toolu_1"), question("toolu_2")];
    log.appendAll([ready(), ...stored]);
    await writer.flush();
    expect(readRigLog(dir, "s1")).toEqual({
      records: stored.map((b) => ({ ...b, at: 7 })) as never,
      skipped: 0,
    });
    await writer.dispose();
  });

  test("later flushes append to the same file", async () => {
    const dir = root();
    const log = createEventLog();
    const writer = createRigLogWriter({ log, root: dir });
    log.appendAll([ready(), request("toolu_1")]);
    await writer.flush();
    log.append(outcome("toolu_1"));
    await writer.dispose();
    expect(readRigLog(dir, "s1").records.map((r) => r.type)).toEqual([
      "permission_request",
      "permission_outcome",
    ]);
  });

  test("dispose flushes and stops listening", async () => {
    const dir = root();
    const log = createEventLog();
    const writer = createRigLogWriter({ log, root: dir, intervalMs: 60_000 });
    log.appendAll([ready(), request("toolu_1")]);
    await writer.dispose();
    log.append(outcome("toolu_1"));
    await Bun.sleep(5);
    expect(readRigLog(dir, "s1").records).toHaveLength(1);
  });

  test("a new main session (fallback after a failed resume) writes to its own file", async () => {
    const dir = root();
    const log = createEventLog();
    const writer = createRigLogWriter({ log, root: dir });
    log.appendAll([ready("s1"), request("toolu_1"), ready("s2"), request("toolu_2", "s2")]);
    await writer.dispose();
    const toolIds = (sid: string) =>
      readRigLog(dir, sid).records.map((r) => ("toolCallId" in r ? r.toolCallId : r.type));
    expect(toolIds("s1")).toEqual(["toolu_1"]);
    expect(toolIds("s2")).toEqual(["toolu_2"]);
  });

  test("subagent requests are stored under the tab's main session", async () => {
    const dir = root();
    const log = createEventLog();
    const writer = createRigLogWriter({ log, root: dir });
    log.appendAll([ready("s1"), request("toolu_9", "child-1")]);
    await writer.dispose();
    expect(readRigLog(dir, "s1").records.map((r) => r.sessionId)).toEqual(["child-1"]);
  });

  test("a session id that is not a safe file name is never written", async () => {
    const dir = root();
    const log = createEventLog();
    const errors: string[] = [];
    const writer = createRigLogWriter({ log, root: dir, onError: (m) => void errors.push(m) });
    log.appendAll([ready("../escape"), request("toolu_1")]);
    await writer.dispose();
    expect(sessionLogPath(dir, "../escape")).toBeUndefined();
    expect(existsSync(join(dir, "escape"))).toBe(false);
    expect(errors).toHaveLength(1);
  });

  test("a failed write is reported, not thrown", async () => {
    const log = createEventLog();
    const errors: string[] = [];
    const writer = createRigLogWriter({
      log,
      root: "/unused",
      append: async () => {
        throw new Error("disk full");
      },
      onError: (m) => void errors.push(m),
    });
    log.appendAll([ready(), request("toolu_1")]);
    await writer.dispose();
    expect(errors).toEqual(["rig events for s1 not saved: disk full"]);
  });
});

describe("readRigLog", () => {
  test("a session with no file has nothing to restore", () => {
    expect(readRigLog(root(), "s1")).toEqual({ records: [], skipped: 0 });
  });

  test("corrupt lines are skipped and counted; the rest still load", () => {
    const dir = root();
    const path = sessionLogPath(dir, "s1") as string;
    mkdirSync(join(path, ".."), { recursive: true });
    const good = JSON.stringify({ v: 1, ...request("toolu_1"), at: 3 });
    writeFileSync(
      path,
      [
        good,
        "not json",
        JSON.stringify({ v: 1, type: "permission_outcome", sessionId: "s1" }),
        JSON.stringify({ v: 2, ...outcome("toolu_1"), at: 4 }),
        "",
        JSON.stringify({ v: 1, ...outcome("toolu_1"), at: 5 }),
        '{"v":1,"type":"perm',
      ].join("\n"),
    );
    const read = readRigLog(dir, "s1");
    expect(read.skipped).toBe(4);
    expect(read.records.map((r) => [r.type, r.at])).toEqual([
      ["permission_request", 3],
      ["permission_outcome", 5],
    ]);
  });

  test("the file path is sessions/<id>/events.jsonl under the Rig home", () => {
    expect(sessionLogPath("/h/.rig", "abc-123")).toBe("/h/.rig/sessions/abc-123/events.jsonl");
    expect(sessionLogPath("/h/.rig", "..")).toBeUndefined();
    expect(sessionLogPath("/h/.rig", "")).toBeUndefined();
  });

  test("reads a real file written by the writer, byte for byte", async () => {
    const dir = root();
    const log = createEventLog({ now: () => 1 });
    const writer = createRigLogWriter({ log, root: dir });
    log.appendAll([ready(), request("toolu_1")]);
    await writer.dispose();
    const line = readFileSync(sessionLogPath(dir, "s1") as string, "utf8");
    expect(JSON.parse(line)).toEqual({ v: 1, ...request("toolu_1"), at: 1 });
  });
});

describe("observer results", () => {
  const result = (
    overview: string,
    assumptions: Array<{ text: string; cites: string[] }>,
    extra = {},
  ) =>
    ({
      type: "observer_result",
      sessionId: "s1",
      model: "qwen3:4b",
      overview,
      assumptions,
      summaries: {},
      ...extra,
    }) as RigEventBody;

  test("are stored and read back; observer status is not stored", async () => {
    const dir = root();
    const log = createEventLog({ now: () => 7 });
    const writer = createRigLogWriter({ log, root: dir });
    const stored = result("Editing", [{ text: "a", cites: ["msg_1"] }], {
      summaries: { c1: "reading" },
      routing: { task: "t", reason: "r", cites: [] },
    });
    log.appendAll([ready(), stored, { type: "observer_status", model: "m", status: "retrying" }]);
    await writer.flush();
    expect(readRigLog(dir, "s1")).toEqual({ records: [{ ...stored, at: 7 }] as never, skipped: 0 });
    await writer.dispose();
  });

  test("restore: one merged result with the last overview, all assumptions once, merged summaries", () => {
    const records = [
      { ...result("first", [{ text: "A", cites: ["msg_1"] }], { summaries: { c1: "x" } }), at: 10 },
      {
        ...result(
          "second",
          [
            { text: "a", cites: ["msg_2"] },
            { text: "B", cites: [] },
          ],
          { summaries: { c2: "y" } },
        ),
        at: 20,
      },
    ] as never;
    expect(restoreObserver("s1", { records, skipped: 0 })).toEqual({
      type: "observer_result",
      sessionId: "s1",
      model: "qwen3:4b",
      overview: "second",
      assumptions: [
        { text: "A", cites: ["msg_1"] },
        { text: "B", cites: [] },
      ],
      summaries: { c1: "x", c2: "y" },
      savedAt: 20,
    });
  });

  test("restore: the recap and open loops come from the last run that has them, not a union", () => {
    const records = [
      { ...result("a", [], { recap: "first", openLoops: ["A", "B"] }), at: 10 },
      { ...result("b", [], { recap: "second", openLoops: ["B"] }), at: 20 },
      { ...result("c", []), at: 30 },
    ] as never;
    const restored = restoreObserver("s1", { records, skipped: 0 });
    expect(restored).toMatchObject({ recap: "second", openLoops: ["B"], overview: "c" });
  });

  test("recap and open loops are stored and read back; old records without them still read", async () => {
    const dir = root();
    const log = createEventLog({ now: () => 7 });
    const writer = createRigLogWriter({ log, root: dir });
    const withLoops = result("o", [], { recap: "r", openLoops: ["x"] });
    log.appendAll([ready(), withLoops, result("old", [])]);
    await writer.flush();
    const { records, skipped } = readRigLog(dir, "s1");
    expect(skipped).toBe(0);
    expect(records[0]).toMatchObject({ recap: "r", openLoops: ["x"] });
    expect(records[1]).not.toHaveProperty("recap");
    await writer.dispose();
  });

  test("the recap block is display only and never stored", async () => {
    const dir = root();
    const log = createEventLog({ now: () => 7 });
    const writer = createRigLogWriter({ log, root: dir });
    log.appendAll([ready(), { type: "recap", sessionId: "s1", recap: "r", loops: ["a"] }]);
    await writer.flush();
    expect(readRigLog(dir, "s1").records).toEqual([]);
    await writer.dispose();
  });

  test("a restored result is not saved again", async () => {
    const dir = root();
    const log = createEventLog();
    const writer = createRigLogWriter({ log, root: dir });
    log.appendAll([ready(), { ...result("o", []), savedAt: 5 } as RigEventBody]);
    await writer.dispose();
    expect(readRigLog(dir, "s1").records).toEqual([]);
  });

  test("restore: nothing saved means no event; routing suggestions are not restored", () => {
    expect(restoreObserver("s1", { records: [], skipped: 0 })).toBeUndefined();
    const records = [
      { ...result("o", [], { routing: { task: "t", reason: "r", cites: [] } }), at: 1 },
    ] as never;
    expect(restoreObserver("s1", { records, skipped: 0 })).not.toHaveProperty("routing");
  });
});

describe("restoreEvent", () => {
  const replay = () => {
    const log = createEventLog();
    log.appendAll([
      ready(),
      toolCall("toolu_1"),
      toolCall("toolu_agent"),
      toolCall("toolu_child", "child-1", "toolu_agent"),
      toolCall("toolu_q"),
    ]);
    return log.all();
  };
  const rec = (b: RigEventBody, at = 1) => ({ ...b, at }) as never;

  test("nothing stored and nothing skipped means no event", () => {
    expect(restoreEvent("s1", { records: [], skipped: 0 }, replay())).toBeUndefined();
  });

  test("anchors each request to its replayed tool call, with its latest outcome", () => {
    const event = restoreEvent(
      "s1",
      {
        records: [
          rec(request("toolu_1")),
          rec(outcome("toolu_1", "reject")),
          rec(question("toolu_q")),
          rec({
            type: "question_answer",
            sessionId: "s1",
            toolCallId: "toolu_q",
            action: "accept",
          }),
        ],
        skipped: 0,
      },
      replay(),
    );
    expect(event).toEqual({
      type: "restored",
      sessionId: "s1",
      items: [
        {
          kind: "permission",
          anchor: "toolu_1",
          request: rec(request("toolu_1")),
          answered: true,
          optionId: "reject",
        },
        {
          kind: "question",
          anchor: "toolu_q",
          request: rec(question("toolu_q")),
          action: "accept",
        },
      ],
      orphans: [],
      skipped: 0,
    } as never);
  });

  test("a subagent's request sits after the Agent tool call that ran it", () => {
    const event = restoreEvent(
      "s1",
      { records: [rec(request("toolu_child", "child-1"))], skipped: 0 },
      replay(),
    );
    expect(event?.type === "restored" && event.items[0]?.anchor).toBe("toolu_agent");
  });

  test("a request left unanswered (Rig quit while waiting) is restored as unanswered", () => {
    const event = restoreEvent("s1", { records: [rec(request("toolu_1"))], skipped: 0 }, replay());
    expect(event?.type === "restored" && event.items[0]).toMatchObject({ answered: false });
  });

  test("records with no replayed tool call are orphans, listed with the skip count", () => {
    const event = restoreEvent(
      "s1",
      { records: [rec(request("toolu_gone")), rec(outcome("toolu_gone"))], skipped: 2 },
      replay(),
    );
    expect(event).toMatchObject({
      items: [],
      orphans: [{ kind: "permission", optionId: "allow", answered: true }],
      skipped: 2,
    });
  });

  test("an outcome without its request has nothing to show, so it counts as skipped", () => {
    const event = restoreEvent("s1", { records: [rec(outcome("toolu_1"))], skipped: 0 }, replay());
    expect(event).toMatchObject({ items: [], skipped: 1 });
  });
});

describe("lastPlan", () => {
  const plan = (...contents: string[]): RigEventBody => ({
    type: "plan",
    sessionId: "s1",
    entries: contents.map((content) => ({ content, status: "pending" as const })),
  });

  test("a writer round trip of two plans gives the second list", async () => {
    const dir = root();
    const log = createEventLog({ now: () => 7 });
    const writer = createRigLogWriter({ log, root: dir });
    log.appendAll([ready(), plan("a", "b"), plan("c")]);
    await writer.flush();
    expect(lastPlan(readRigLog(dir, "s1"), "s1")).toEqual([{ content: "c", status: "pending" }]);
    await writer.dispose();
  });

  test("readRigLogAsync reads what readRigLog reads; a missing file is empty", async () => {
    const dir = root();
    const log = createEventLog({ now: () => 7 });
    const writer = createRigLogWriter({ log, root: dir });
    log.appendAll([ready(), plan("a")]);
    await writer.dispose();
    expect(await readRigLogAsync(dir, "s1")).toEqual(readRigLog(dir, "s1"));
    expect(await readRigLogAsync(dir, "nope")).toEqual({ records: [], skipped: 0 });
  });

  test("no plan record gives an empty list", () => {
    expect(lastPlan({ records: [], skipped: 0 }, "s1")).toEqual([]);
  });

  test("a child session's later plan is not the main session's list", () => {
    const records = [
      { ...plan("mine"), at: 1 },
      { ...plan("child"), sessionId: "child", at: 2 },
    ] as never;
    expect(lastPlan({ records, skipped: 0 }, "s1")).toEqual([
      { content: "mine", status: "pending" },
    ]);
  });

  test("restorePlan gives the saved list back unless the replay already has one", () => {
    const read = { records: [{ ...plan("a"), at: 4 }] as never, skipped: 0 };
    expect(restorePlan("s1", read, [])).toEqual({
      type: "plan",
      sessionId: "s1",
      entries: [{ content: "a", status: "pending" }],
      savedAt: 4,
      round: 1,
    });
    const replayed = [{ ...plan("b"), seq: 1, at: 0 }] as never;
    expect(restorePlan("s1", read, replayed)).toBeUndefined();
    expect(restorePlan("s1", { records: [], skipped: 0 }, [])).toBeUndefined();
  });

  test("restorePlan carries the round the saved plans had reached", () => {
    const done = (text: string) => ({
      ...plan(text),
      entries: [{ content: text, status: "completed" }],
    });
    const records = [
      { ...plan("a"), at: 1 },
      { ...done("a"), at: 2 },
      { ...plan("child"), sessionId: "child", at: 3 },
      { ...plan("b"), at: 4 },
      { ...done("b"), at: 5 },
      { ...plan("c"), at: 6 },
    ] as never;
    expect(restorePlan("s1", { records, skipped: 0 }, [])).toMatchObject({ round: 3 });
  });

  test("a restored plan is already on disk, so it is not saved again", async () => {
    const dir = root();
    const log = createEventLog();
    const writer = createRigLogWriter({ log, root: dir });
    log.appendAll([ready(), { ...plan("a"), savedAt: 3 } as RigEventBody]);
    await writer.dispose();
    expect(readRigLog(dir, "s1").records).toEqual([]);
  });

  test("restoreEvent ignores plan records", () => {
    const record = { ...plan("a"), at: 1 } as never;
    expect(restoreEvent("s1", { records: [record], skipped: 0 }, [])).toBeUndefined();
  });
});

describe("logs written before the local runner", () => {
  const OLD_LOG = [
    {
      v: 1,
      type: "observer_result",
      sessionId: "s1",
      at: 1,
      model: "qwen3-coder:latest",
      overview: "Reading auth.",
      assumptions: [],
      summaries: {},
    },
    // The status event carried "offline" then; it was never stored, but a stray line must not hurt.
    { v: 1, type: "observer_status", model: "qwen3-coder:latest", status: "offline", at: 2 },
  ]
    .map((r) => JSON.stringify(r))
    .join("\n");

  test("an old log with a pre-runner model id and an offline status line still loads", () => {
    const dir = root();
    mkdirSync(join(dir, "sessions", "s1"), { recursive: true });
    writeFileSync(join(dir, "sessions", "s1", "events.jsonl"), `${OLD_LOG}\n`);
    const read = readRigLog(dir, "s1");
    expect(read.records).toMatchObject([{ type: "observer_result", model: "qwen3-coder:latest" }]);
    expect(read.skipped).toBe(1);
    expect(restoreObserver("s1", read)).toMatchObject({
      type: "observer_result",
      overview: "Reading auth.",
    });
  });

  test("observer status events are never written to the log, key or no key", async () => {
    const dir = root();
    const log = createEventLog();
    const writer = createRigLogWriter({ log, root: dir });
    log.appendAll([
      ready(),
      { type: "observer_status", model: "m", status: "retrying" },
      { type: "observer_status", model: "m", status: "paused" },
      request("t1"),
    ]);
    await writer.dispose();
    const text = readFileSync(join(dir, "sessions", "s1", "events.jsonl"), "utf8");
    expect(text).not.toContain("observer_status");
    expect(text).toContain("permission_request");
  });
});
