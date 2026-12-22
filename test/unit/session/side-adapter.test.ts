import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { createSideAdapter, TIMED_OUT, withTimeout } from "../../../src/session/side-adapter.ts";
import { FAKE_SESSION, FakeAgent, type FakeScript } from "../../support/fake-agent.ts";

function setup(script: FakeScript = {}) {
  const fake = new FakeAgent(script);
  const cwd = join(mkdtempSync(join(tmpdir(), "rig-side-")), "usage-probe");
  const reports: string[] = [];
  const side = createSideAdapter({ launch: fake.launch, cwd, report: (m) => reports.push(m) });
  return { fake, cwd, reports, side };
}

describe("side adapter", () => {
  test("starts lazily once, its home session in its own cwd (created), and is reused", async () => {
    const s = setup();
    expect(s.fake.launches).toBe(0);
    const first = await s.side.live("probe");
    const second = await s.side.live("probe");
    expect(first).toBeDefined();
    expect(second).toBe(first);
    expect(first?.home.sessionId).toBe(FAKE_SESSION);
    expect(s.fake.launches).toBe(1);
    expect((s.fake.newParams[0] as { cwd: string }).cwd).toBe(s.cwd);
    expect(existsSync(s.cwd)).toBe(true);
    await s.side.close();
  });

  test("callers that arrive while it starts share the one start", async () => {
    const s = setup();
    const [a, b] = await Promise.all([s.side.live("usage"), s.side.live("context")]);
    expect(a).toBeDefined();
    expect(b).toBe(a);
    expect(s.fake.launches).toBe(1);
    await s.side.close();
  });

  test("a failed start is reported under the caller's label and dropped; the next call relaunches", async () => {
    const s = setup({ initialize: { error: RequestError.internalError(undefined, "boom") } });
    expect(await s.side.live("usage probe")).toBeUndefined();
    expect(s.reports.join("\n")).toContain("usage probe didn't start");
    expect(s.reports.join("\n")).toContain("boom");
    expect(await s.side.live("usage probe")).toBeUndefined();
    expect(s.fake.launches).toBe(2);
    await s.side.close();
  });

  test("drop() stops the adapter; the next call starts a fresh one", async () => {
    const s = setup();
    const first = await s.side.live("probe");
    s.side.drop();
    await Bun.sleep(10);
    expect(s.fake.terminations).toBe(1);
    const second = await s.side.live("probe");
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect(s.fake.launches).toBe(2);
    await s.side.close();
  });

  test("drop(session) leaves a newer session alone", async () => {
    const s = setup();
    const first = await s.side.live("probe");
    s.side.drop();
    const second = await s.side.live("probe");
    s.side.drop(first);
    expect(await s.side.live("probe")).toBe(second);
    await s.side.close();
  });

  test("gives raw access to the same adapter", async () => {
    const s = setup();
    const session = await s.side.live("probe");
    const fork = await session?.agent.request("session/fork", {
      sessionId: "tab",
      cwd: "/p",
      mcpServers: [],
    });
    expect(fork?.sessionId).toBe("fake-fork-1");
    expect(s.fake.launches).toBe(1);
    await s.side.close();
  });

  test("a permission request or question on a side session is cancelled at once", async () => {
    const s = setup({
      turns: [
        {
          steps: [
            {
              kind: "permission",
              data: {
                sessionId: FAKE_SESSION,
                toolCall: { toolCallId: "t1", title: "Write" },
                options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
              },
            },
            {
              kind: "elicitation",
              data: {
                sessionId: FAKE_SESSION,
                toolCallId: "t2",
                mode: "form",
                message: "Which?",
                requestedSchema: {
                  type: "object",
                  properties: {
                    question_0: {
                      type: "string",
                      title: "Pick",
                      oneOf: [{ const: "a", title: "A" }],
                    },
                  },
                },
              },
            },
          ],
        },
      ],
    });
    const session = await s.side.live("probe");
    await session?.home.prompt("/usage");
    expect(s.fake.permissionResponses).toEqual([{ outcome: { outcome: "cancelled" } }]);
    expect(s.fake.elicitationResponses).toEqual([{ action: "cancel" }]);
    // Both reached Rig as asks (not as unparseable requests) before they were cancelled.
    const kinds = s.side.log.all().map((e) => e.type);
    expect(kinds).toContain("permission_request");
    expect(kinds).toContain("question");
    await s.side.close();
  });

  test("close() stops the adapter; later calls start nothing", async () => {
    const s = setup();
    await s.side.live("probe");
    await s.side.close();
    expect(s.fake.terminations).toBe(1);
    expect(await s.side.live("probe")).toBeUndefined();
    expect(s.fake.launches).toBe(1);
  });

  test("close() during a start leaves nothing running", async () => {
    const s = setup({ newSession: { steps: [{ kind: "pause" }] } });
    const starting = s.side.live("probe");
    await Bun.sleep(10);
    await s.side.close();
    expect(await starting).toBeUndefined();
    // Shutdown and the failed start each stop the one launch; nothing is relaunched.
    expect(s.fake.terminations).toBeGreaterThanOrEqual(1);
    expect(s.fake.launches).toBe(1);
    expect(s.reports).toEqual([]);
  });
});

describe("withTimeout", () => {
  test("answers the work's value in time, TIMED_OUT after", async () => {
    expect(await withTimeout(Promise.resolve(1), 50)).toBe(1);
    expect(await withTimeout(new Promise(() => {}), 5)).toBe(TIMED_OUT);
  });

  test("passes the work's rejection on", async () => {
    await expect(withTimeout(Promise.reject(new Error("no")), 50)).rejects.toThrow("no");
  });
});
