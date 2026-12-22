import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { createSideAdapter, SIDE_LOG_KEEP } from "../../../src/session/side-adapter.ts";
import { createUsageProbe } from "../../../src/session/usage-probe.ts";
import { FAKE_SESSION, FakeAgent, type FakeScript, type Turn } from "../../support/fake-agent.ts";

const USAGE_REPLY = [
  "## Usage",
  "",
  "### Limits",
  "",
  "**5-hour limit** — **12%** · Resets 3pm",
  "",
  "**Weekly · all models** — **39%**",
  "",
].join("\n");

const reply = (text: string): Turn => ({
  steps: [
    {
      kind: "update",
      data: {
        sessionId: FAKE_SESSION,
        update: {
          sessionUpdate: "agent_message_chunk",
          messageId: "u1",
          content: { type: "text", text },
        },
      },
    },
  ],
});

const LIMITS = {
  fiveHour: { percent: 12, resets: "3pm" },
  week: { percent: 39 },
  models: [],
  available: true,
};

function setup(script: FakeScript, timeoutMs?: number) {
  const fake = new FakeAgent(script);
  const cwd = join(mkdtempSync(join(tmpdir(), "rig-probe-")), "usage-probe");
  const reports: string[] = [];
  const report = (m: string) => reports.push(m);
  const side = createSideAdapter({ launch: fake.launch, cwd, report });
  const probe = createUsageProbe({
    side,
    report,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  return { fake, cwd, reports, side, probe };
}

describe("usage probe (side session)", () => {
  test("starts lazily once, in its own cwd (created), and is reused", async () => {
    const s = setup({ turns: [reply(USAGE_REPLY), reply(USAGE_REPLY)] });
    expect(s.fake.launches).toBe(0);
    expect(await s.probe.check()).toEqual(LIMITS);
    expect(await s.probe.check()).toEqual(LIMITS);
    expect(s.fake.launches).toBe(1);
    expect(s.fake.newParams).toHaveLength(1);
    expect((s.fake.newParams[0] as { cwd: string }).cwd).toBe(s.cwd);
    expect(existsSync(s.cwd)).toBe(true);
    expect(
      s.fake.prompts.map((p) => (p as { prompt: Array<{ text: string }> }).prompt[0]?.text),
    ).toEqual(["/usage", "/usage"]);
    await s.probe.close();
  });

  test("a check while one runs shares it: one request", async () => {
    const s = setup({ turns: [{ steps: [{ kind: "pause" }, ...reply(USAGE_REPLY).steps] }] });
    const first = s.probe.check();
    const second = s.probe.check();
    expect(second).toBe(first);
    await Bun.sleep(10);
    s.fake.release();
    expect(await first).toEqual(LIMITS);
    expect(s.fake.prompts).toHaveLength(1);
    await s.probe.close();
  });

  test("times out: reports, stops the side session, answers undefined", async () => {
    const s = setup({ turns: [{ steps: [{ kind: "pause" }] }] }, 20);
    expect(await s.probe.check()).toBeUndefined();
    expect(s.reports.join("\n")).toContain("timed out");
    await Bun.sleep(10);
    expect(s.fake.terminations).toBe(1);
    await s.probe.close();
  });

  test("a start that never answers times out too, with the real reason", async () => {
    const s = setup({ newSession: { steps: [{ kind: "pause" }] } }, 20);
    expect(await s.probe.check()).toBeUndefined();
    expect(s.reports.join("\n")).toContain("timed out");
    expect(s.reports.join("\n")).not.toContain("didn't start");
    await s.probe.close();
  });

  test("an adapter that ignores cancel times out, then the next check relaunches", async () => {
    const s = setup(
      { ignoreCancel: true, turns: [{ steps: [{ kind: "pause" }] }, reply(USAGE_REPLY)] },
      30,
    );
    expect(await s.probe.check()).toBeUndefined();
    expect(await s.probe.check()).toEqual(LIMITS);
    expect(s.fake.launches).toBe(2);
    await s.probe.close();
  });

  test("a long run of checks keeps the side log bounded and each reads only its own reply", async () => {
    const n = 50;
    const s = setup({ turns: Array.from({ length: n }, () => reply(USAGE_REPLY)) });
    for (let i = 0; i < n; i++) expect(await s.probe.check()).toEqual(LIMITS);
    expect(s.side.log.all().length).toBeLessThanOrEqual(SIDE_LOG_KEEP);
    expect(s.reports).toEqual([]);
    await s.probe.close();
    await s.side.close();
  });

  test("a reply that isn't a usage report is reported and answers undefined", async () => {
    const s = setup({ turns: [reply("hello")] });
    expect(await s.probe.check()).toBeUndefined();
    expect(s.reports).toHaveLength(1);
    await s.probe.close();
  });

  test("a failed start is reported, never thrown", async () => {
    const s = setup({ initialize: { error: RequestError.internalError(undefined, "boom") } });
    expect(await s.probe.check()).toBeUndefined();
    expect(s.reports.join("\n")).toContain("boom");
    await s.probe.close();
  });

  test("a closed probe starts nothing; closing the side adapter stops its process", async () => {
    const s = setup({ turns: [reply(USAGE_REPLY)] });
    await s.probe.check();
    // The window's side adapter is shared, so the window closes it after its probes.
    await s.probe.close();
    await s.side.close();
    expect(s.fake.terminations).toBe(1);
    expect(await s.probe.check()).toBeUndefined();
    expect(s.fake.launches).toBe(1);
  });
});
