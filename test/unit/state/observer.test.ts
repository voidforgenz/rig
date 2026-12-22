import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../src/state/events.ts";
import { initialObserver, reduceObserver } from "../../../src/state/observer.ts";
import { stamp } from "../../support/events.ts";

const S = "main";
const fold = (bodies: RigEventBody[]) => stamp(bodies).reduce(reduceObserver, initialObserver(S));
const result = (overview: string, extra: Partial<RigEventBody> = {}): RigEventBody =>
  ({
    type: "observer_result",
    sessionId: S,
    model: "qwen3:4b",
    overview,
    assumptions: [],
    summaries: {},
    ...extra,
  }) as RigEventBody;

describe("observer state", () => {
  test("starts with nothing", () => {
    expect(fold([])).toEqual({ sessionId: S, summaries: {}, openLoops: [] });
  });

  test("a result sets the overview, model, time and status online", () => {
    expect(fold([result("Editing auth.")])).toEqual({
      sessionId: S,
      status: "online",
      model: "qwen3:4b",
      overview: "Editing auth.",
      updatedAt: 1000,
      summaries: {},
      openLoops: [],
    });
  });

  test("a result stores the recap and open loops; the latest run replaces them", () => {
    const s = fold([
      result("a", { recap: "goal", openLoops: ["x", "y"] } as Partial<RigEventBody>),
      result("b", { recap: "goal 2", openLoops: ["y"] } as Partial<RigEventBody>),
    ]);
    expect(s.recap).toBe("goal 2");
    expect(s.openLoops).toEqual(["y"]);
    const cleared = fold([
      result("a", { openLoops: ["x"] } as Partial<RigEventBody>),
      result("b", { recap: "g", openLoops: [] } as Partial<RigEventBody>),
    ]);
    expect(cleared.openLoops).toEqual([]);
  });

  test("a result from an old log (no recap, no loops) keeps what was there", () => {
    const s = fold([
      result("a", { recap: "goal", openLoops: ["x"] } as Partial<RigEventBody>),
      result("b"),
    ]);
    expect(s.recap).toBe("goal");
    expect(s.openLoops).toEqual(["x"]);
  });

  test("summaries merge across runs; the latest routing suggestion wins", () => {
    const routing = { task: "rename", reason: "mechanical", cites: [] };
    const s = fold([
      result("a", { summaries: { c1: "reading" } } as Partial<RigEventBody>),
      result("b", { summaries: { c2: "testing" }, routing } as Partial<RigEventBody>),
    ]);
    expect(s.summaries).toEqual({ c1: "reading", c2: "testing" });
    expect(s.routing).toEqual(routing);
    expect(s.overview).toBe("b");
  });

  test("a run without a suggestion clears the old one", () => {
    const routing = { task: "rename", reason: "r", cites: [] };
    const s = fold([result("a", { routing } as Partial<RigEventBody>), result("b")]);
    expect(s.routing).toBeUndefined();
  });

  test("status events set status and model, keeping the last overview", () => {
    const s = fold([
      result("a"),
      { type: "observer_status", model: "qwen3:4b", status: "retrying" },
    ]);
    expect(s).toMatchObject({ status: "retrying", overview: "a", model: "qwen3:4b" });
    const back = stamp([{ type: "observer_status", model: "m", status: "online" }], 9)[0];
    expect(back && reduceObserver(s, back).status).toBe("online");
  });

  test("a restored result keeps its saved time", () => {
    expect(fold([result("a", { savedAt: 42 } as Partial<RigEventBody>)]).updatedAt).toBe(42);
  });

  test("another session's result is ignored", () => {
    expect(fold([{ ...result("x"), sessionId: "other" } as RigEventBody]).overview).toBeUndefined();
  });
});
