import { describe, expect, test } from "bun:test";
import { CAPS, OUTPUT_JSON_SCHEMA, parseObserverOutput } from "../../../src/observer/output.ts";
import type { ObserverWindow } from "../../../src/observer/window.ts";

const window: ObserverWindow = {
  prompt: "rename getUsr to getUser",
  lines: [],
  ids: new Set(["msg_1", "toolu_1", "c1"]),
  children: ["c1"],
  paths: ["src/users/repo.ts"],
};
const parse = (value: unknown, w: ObserverWindow = window) =>
  parseObserverOutput(JSON.stringify(value), w);
const valid = {
  overview: "Fixing the login bug.",
  assumptions: [{ text: "Sessions are stored in Redis.", cites: ["toolu_1"] }],
  summaries: { c1: "reading auth code" },
  recap: "Fixing the login bug; the cause is found, the fix is not written.",
  open_loops: ["Decide whether to keep the old cookie name"],
  routing_reason: "needs debugging",
  request_kind: "needs_judgement",
  mechanical_task: "",
};
const mechanical = {
  ...valid,
  routing_reason: "a rename",
  request_kind: "mechanical",
  mechanical_task: "rename getUsr",
};

describe("observer output", () => {
  test("valid output becomes a result", () => {
    expect(parse(valid)).toEqual({
      ok: true,
      value: {
        overview: "Fixing the login bug.",
        assumptions: [{ text: "Sessions are stored in Redis.", cites: ["toolu_1"] }],
        summaries: { c1: "reading auth code" },
        recap: "Fixing the login bug; the cause is found, the fix is not written.",
        openLoops: ["Decide whether to keep the old cookie name"],
      },
    });
  });

  test("recap and open loops are plain text, capped, empty ones dropped, at most 8 loops", () => {
    const r = parse({
      ...valid,
      recap: `\u001b[31m${"r".repeat(300)}\u001b[0m`,
      open_loops: ["  ", ...Array.from({ length: 12 }, (_, i) => `loop ${i} ${"x".repeat(200)}`)],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.recap).toBe(`${"r".repeat(CAPS.recap - 1)}…`);
    expect(r.value.openLoops).toHaveLength(8);
    expect(r.value.openLoops[0]).toStartWith("loop 0 ");
    for (const l of r.value.openLoops) expect(l.length).toBeLessThanOrEqual(CAPS.loop);
  });

  test("an empty recap is left out so it cannot overwrite an earlier one", () => {
    const r = parse({ ...valid, recap: " \u001b[2J " });
    expect(r.ok && "recap" in r.value).toBe(false);
  });

  test("veto: never mechanical when the observer saw the agent make a choice (an assumption)", () => {
    const r = parse({
      ...mechanical,
      assumptions: [{ text: "picked the HTTP timeout", cites: ["msg_1"] }],
    });
    expect(r.ok && r.value.routing).toBeUndefined();
  });

  test("request_kind 'mechanical' becomes a routing suggestion", () => {
    const r = parse({ ...mechanical, assumptions: [] });
    expect(r.ok && r.value.routing).toEqual({
      task: "rename getUsr",
      reason: "a rename",
      cites: [],
    });
  });

  test("mechanical with no task falls back to the request", () => {
    const r = parse({ ...mechanical, assumptions: [], mechanical_task: " " });
    expect(r.ok && r.value.routing?.task).toBe("rename getUsr to getUser");
  });

  test("veto: never mechanical when the request or touched paths are a critical area", () => {
    for (const w of [
      { ...window, prompt: "rename the session cookie" },
      { ...window, prompt: "add a currency field to the payment payload" },
      { ...window, prompt: "store the api_key in config" },
      { ...window, paths: ["db/migrations/0042_rename.sql"] },
      { ...window, paths: ["src/auth/session.ts"] },
    ]) {
      const r = parse(mechanical, w);
      expect({ w: w.paths, routing: r.ok && r.value.routing }).toEqual({
        w: w.paths,
        routing: undefined,
      });
    }
  });

  test("not JSON is a skip with a reason", () => {
    expect(parseObserverOutput("Sure! Here's", window)).toMatchObject({ ok: false });
  });

  test("wrong shape is a skip naming the field", () => {
    const r = parse({ ...valid, overview: 3 });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toContain("overview");
  });

  test("citations outside the window are dropped; an assumption left with none is dropped", () => {
    const r = parse({
      ...valid,
      assumptions: [
        { text: "kept", cites: ["msg_1", "msg_404"] },
        { text: "invented", cites: ["msg_404"] },
      ],
    });
    expect(r.ok && r.value.assumptions).toEqual([{ text: "kept", cites: ["msg_1"] }]);
  });

  test("summaries only for subagents in the window", () => {
    const r = parse({ ...valid, summaries: { c1: "a", ghost: "b" } });
    expect(r.ok && r.value.summaries).toEqual({ c1: "a" });
  });

  test("injection rules: escapes and controls stripped, lengths capped", () => {
    const r = parse({
      overview: `\u001b]52;c;ZXZpbA==\u0007ok\u001b[2J ${"o".repeat(400)}`,
      assumptions: [{ text: `\u0000${"a".repeat(300)}`, cites: ["msg_1"] }],
      summaries: { c1: "s".repeat(100) },
      recap: "r",
      open_loops: [],
      routing_reason: "r",
      request_kind: "needs_judgement",
      mechanical_task: "",
    });
    if (!r.ok) throw new Error(r.reason);
    expect(r.value.overview.startsWith("ok ")).toBe(true);
    expect(r.value.overview).not.toContain("\u001b");
    expect(r.value.overview.length).toBe(CAPS.overview);
    expect(r.value.assumptions[0]?.text.length).toBe(CAPS.assumption);
    expect(r.value.summaries.c1?.length).toBe(CAPS.summary);
  });

  test("overview keeps at most three lines", () => {
    const r = parse({ ...valid, overview: "a\nb\n\nc\nd" });
    expect(r.ok && r.value.overview).toBe("a\nb\nc");
  });

  test("at most five assumptions per run; empty ones dropped", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      text: i === 0 ? "  " : `a${i}`,
      cites: ["msg_1"],
    }));
    const r = parse({ ...valid, assumptions: many });
    expect(r.ok && r.value.assumptions.map((a) => a.text)).toEqual(["a1", "a2", "a3", "a4", "a5"]);
  });

  test("the JSON schema sent as `format` requires every key, the routing reason before the call", () => {
    expect(OUTPUT_JSON_SCHEMA).toMatchObject({
      type: "object",
      required: [
        "overview",
        "assumptions",
        "summaries",
        "recap",
        "open_loops",
        "routing_reason",
        "request_kind",
        "mechanical_task",
      ],
    });
  });
});
