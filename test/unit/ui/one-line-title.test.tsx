import { describe, expect, test } from "bun:test";
import { PRESETS } from "../../../src/privacy/redact.ts";
import { createEventLog } from "../../../src/state/event-log.ts";
import type { RigEventBody } from "../../../src/state/events.ts";
import { initialTranscript, reduceTranscript } from "../../../src/state/transcript.ts";
import { tickerRows } from "../../../src/ui/input/ticker.tsx";
import { activity } from "../../../src/ui/transcript/liveness.ts";
import { oneLine } from "../../../src/ui/transcript/tool-label.ts";
import { mountApp, permission, SID } from "../../support/ui.tsx";

const SCRIPT = [
  "export REGISTRY_AUTH_FILE=/tmp/auth.json",
  ...Array.from({ length: 8 }, (_, i) => `echo step-${i + 1}`),
].join("\n");
const ONE = "export REGISTRY_AUTH_FILE=/tmp/auth.json +8 lines";

const prompt: RigEventBody = { type: "user_prompt", sessionId: SID, text: "go" };
const bash = (
  status: "in_progress" | "completed",
  title = SCRIPT,
  extra: object = {},
): RigEventBody => ({
  type: "tool_call",
  sessionId: SID,
  toolCallId: "b1",
  title,
  toolName: "Bash",
  kind: "execute",
  status,
  ...extra,
});
const fold = (bodies: RigEventBody[]) =>
  createEventLog({ now: () => 1_000 })
    .appendAll(bodies)
    .reduce(reduceTranscript, initialTranscript(SID));

describe("oneLine", () => {
  test("first non-empty line plus the count of the rest", () => {
    expect(oneLine(SCRIPT)).toBe(ONE);
    expect(oneLine("\n\n  git push \n\n")).toBe("  git push ");
    expect(oneLine("a\n\nb\n")).toBe("a +1 lines");
    expect(oneLine("git push")).toBe("git push");
  });
});

describe("a multi-line Bash title is one line", () => {
  test("footer activity verb", () => {
    const tr = fold([prompt, bash("in_progress")]);
    const a = activity({
      items: tr.items,
      times: tr.times,
      lastUpdateAt: 1_000,
      waiting: false,
      now: 2_000,
    });
    expect(a.verb).toBe(`running ${ONE}`);
  });

  test("ticker row", () => {
    const rows = tickerRows(fold([prompt, bash("completed")]), 5);
    expect(rows[0]?.name).toBe(ONE);
  });

  test("thread tool row is one row; the open body keeps the full command", async () => {
    const { frame } = await mountApp({
      width: 160,
      height: 50,
      events: [prompt, bash("completed", SCRIPT, { content: [{ type: "text", text: "OUT" }] })],
    });
    const f = await frame();
    expect(f.split("\n").filter((l) => l.includes("REGISTRY_AUTH_FILE"))).toHaveLength(1);
    expect(f).toContain(ONE);
    expect(f).not.toContain("echo step-3");
  });

  test("footer shows the collapsed label", async () => {
    const { frame } = await mountApp({
      width: 200,
      height: 40,
      events: [prompt, bash("in_progress")],
    });
    const f = await frame();
    expect(f).toContain(`running ${ONE}`);
    expect(f).not.toContain("echo step-3");
  });

  test("permission: the thread row is one line; the window body shows the full script", async () => {
    const { frame } = await mountApp({
      width: 240,
      height: 60,
      events: [prompt, { ...(permission() as object), title: SCRIPT } as RigEventBody],
    });
    const f = await frame();
    expect(f).toContain("echo step-8");
    expect(f).toContain(`${ONE} waiting`);
    expect(f).toContain("$ export REGISTRY_AUTH_FILE");
  });

  test("permission window body under strict redaction masks the script", async () => {
    const { frame } = await mountApp({
      width: 160,
      height: 60,
      redact: { initial: { on: true, switches: [...PRESETS.strict] } },
      events: [prompt, { ...(permission() as object), title: SCRIPT } as RigEventBody],
    });
    const f = await frame();
    expect(f).not.toContain("step-8");
  });

  test("the open row shows the full command first, then the content", async () => {
    const { setup, frame } = await mountApp({
      width: 160,
      height: 60,
      events: [prompt, bash("completed", SCRIPT, { content: [{ type: "text", text: "OUT" }] })],
    });
    expect(await frame()).not.toContain("echo step-8");
    setup.mockInput.pressKey("p", { ctrl: true });
    setup.mockInput.pressKey("e", { ctrl: true });
    const f = await frame();
    expect(f).toContain("echo step-8");
    expect(f.indexOf("echo step-8")).toBeLessThan(f.indexOf("OUT"));
  });

  test("a collapsed title with no content still opens to the full command", async () => {
    const { setup, frame } = await mountApp({
      width: 160,
      height: 60,
      events: [prompt, bash("completed")],
    });
    setup.mockInput.pressKey("p", { ctrl: true });
    setup.mockInput.pressKey("e", { ctrl: true });
    expect(await frame()).toContain("echo step-8");
  });

  test("the open body is masked like the row", async () => {
    const { setup, frame } = await mountApp({
      width: 160,
      height: 60,
      redact: { initial: { on: true, switches: [...PRESETS.strict] } },
      events: [prompt, bash("completed")],
    });
    setup.mockInput.pressKey("p", { ctrl: true });
    setup.mockInput.pressKey("e", { ctrl: true });
    const f = await frame();
    expect(f).not.toContain("step-8");
    expect(f).toMatch(/export █+/);
  });

  test("an orphan permission line is one row", async () => {
    const { frame } = await mountApp({
      width: 240,
      height: 60,
      events: [
        {
          type: "restored",
          sessionId: SID,
          items: [],
          orphans: [
            {
              kind: "permission",
              request: { ...(permission() as object), title: SCRIPT },
              answered: true,
              optionId: "allow-once",
            },
          ],
          skipped: 0,
        } as unknown as RigEventBody,
      ],
    });
    const f = await frame();
    expect(f).toContain(`permission: ${ONE} → Allow once`);
    expect(f).not.toContain("echo step-3");
  });

  test("redacted mode masks the collapsed label", async () => {
    const { frame } = await mountApp({
      width: 160,
      height: 50,
      redact: { initial: { on: true, switches: [...PRESETS.strict] } },
      events: [
        prompt,
        bash("completed", SCRIPT.replace("/tmp/auth.json", "/Users/zed/secret.json")),
      ],
    });
    const f = await frame();
    expect(f).not.toContain("REGISTRY_AUTH_FILE");
    expect(f).not.toContain("secret.json");
    expect(f).not.toContain("echo step-3");
    expect(f).toMatch(/export █+/);
  });
});
