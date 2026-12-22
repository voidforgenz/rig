import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../../src/state/events.ts";
import type { SubagentEntry } from "../../../../src/state/subagents.ts";
import { AGENT_LINGER_MS, shownAgents } from "../../../../src/ui/panel/sections/agents.tsx";
import { mountApp, SID } from "../../../support/ui.tsx";

const OPEN = { panelWidth: 58, tickerWidth: 26, collapsed: [] };
const panelRows = (frame: string) => frame.split("\n").map((l) => l.slice(-57));

const entry = (status: SubagentEntry["status"], endedAt?: number, id = "c"): SubagentEntry =>
  ({
    sessionId: id,
    status,
    startedAt: 0,
    ...(endedAt === undefined ? {} : { endedAt }),
  }) as SubagentEntry;

describe("shownAgents", () => {
  test("a done agent lingers for 30 s after it ends", () => {
    const e = entry("done", 1_000);
    expect(shownAgents([e], 1_000 + AGENT_LINGER_MS - 1, undefined).shown).toEqual([e]);
    const gone = shownAgents([e], 1_000 + AGENT_LINGER_MS, undefined);
    expect(gone.shown).toEqual([]);
    expect(gone.hidden).toEqual([e]);
  });

  test("a failed agent stays until a prompt after its end", () => {
    const e = entry("failed", 1_000);
    const late = 1_000 + 10 * AGENT_LINGER_MS;
    expect(shownAgents([e], late, undefined).shown).toEqual([e]);
    expect(shownAgents([e], late, 999).shown).toEqual([e]);
    expect(shownAgents([e], late, 1_001).hidden).toEqual([e]);
  });

  test("a running agent is always shown", () => {
    const e = entry("running");
    expect(shownAgents([e], 10 * AGENT_LINGER_MS, 5_000).shown).toEqual([e]);
  });
});

const sub = (id: string, state: string, agentType: string, stopReason?: string): RigEventBody => ({
  type: "subagent",
  sessionId: SID,
  childSessionId: id,
  agentType,
  state,
  ...(stopReason ? { stopReason } : {}),
});

describe("AGENTS fade", () => {
  test("old done agents collapse to one line; the running one keeps its row", async () => {
    let at = 1_000;
    let now = 1_000;
    const { frame, log, clock } = await mountApp({
      layout: OPEN,
      height: 50,
      logNow: () => at,
      now: () => now,
    });
    for (const id of ["d1", "d2", "d3"]) {
      log.append(sub(id, "running", `old${id}`));
      log.append(sub(id, "completed", `old${id}`, "end_turn"));
    }
    now = 1_000 + AGENT_LINGER_MS + 5_000;
    at = now;
    log.append(sub("r1", "running", "worker"));
    clock.advance(200);
    const rows = panelRows(await frame());
    expect(rows.find((l) => l.includes("agents"))).toContain("1 running · 3 done");
    expect(rows.filter((l) => l.includes("old"))).toEqual([]);
    expect(rows.some((l) => l.includes("worker"))).toBe(true);
    expect(rows.some((l) => l.includes("✓ 3 done this session"))).toBe(true);
  });

  test("all hidden: just the done line, no empty state", async () => {
    let at = 1_000;
    const { frame, log } = await mountApp({
      layout: OPEN,
      height: 50,
      logNow: () => at,
      now: () => 100_000,
    });
    log.append(sub("d1", "running", "gone"));
    log.append(sub("d1", "completed", "gone", "end_turn"));
    at = 100_000;
    const screen = await frame();
    expect(screen).toContain("✓ 1 done this session");
    expect(screen).not.toContain("No subagents yet.");
    expect(screen).not.toContain("gone");
  });

  test("a done agent drops off with nothing else running", async () => {
    let now = 1_000;
    const { frame, log, clock } = await mountApp({ layout: OPEN, height: 50, now: () => now });
    log.append(sub("d1", "running", "fleeting"));
    log.append(sub("d1", "completed", "fleeting", "end_turn"));
    expect(await frame()).toContain("fleeting");
    now = 1_000 + AGENT_LINGER_MS + 1_000;
    clock.advance(AGENT_LINGER_MS + 2_000);
    const screen = await frame();
    expect(screen).not.toContain("fleeting");
    expect(screen).toContain("✓ 1 done this session");
  });
});

describe("AgentRow", () => {
  test("a done agent shows a green check and no time when sub-second", async () => {
    const { setup, frame, log, theme } = await mountApp({
      layout: OPEN,
      height: 50,
      logNow: () => 1_000,
      now: () => 1_000,
    });
    log.append(sub("d1", "running", "quick"));
    log.append(sub("d1", "completed", "quick", "end_turn"));
    const screen = await frame();
    const rows = screen.split("\n");
    const at = rows.findIndex((l) => l.includes("quick"));
    expect(rows[at]).toContain("✓ quick");
    expect(rows[at + 1]).toMatch(/done\s/);
    expect(rows[at + 1]).not.toContain("done 0s");
    const sp = setup.captureSpans().lines.flatMap((l) => l.spans);
    const b = sp.find((s) => s.text.includes("✓ "))?.fg?.buffer;
    const hex =
      b && `#${[b[0], b[1], b[2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`;
    expect(hex).toBe(theme.ok);
  });

  test("a failed agent with a sub-second span shows no time", async () => {
    const { frame, log } = await mountApp({
      layout: OPEN,
      height: 50,
      logNow: () => 1_000,
      now: () => 1_000,
    });
    log.append(sub("f1", "running", "oops"));
    log.append(sub("f1", "failed", "oops", "error"));
    const row = (await frame()).split("\n").find((l) => /\boops\b/.test(l)) ?? "";
    expect(row).toContain("✗ oops");
    expect(row).not.toContain("0s");
  });
});

describe("AGENTS row width", () => {
  test("no row passes the content width at panel width 38", async () => {
    const { frame, log, setup } = await mountApp({
      width: 120,
      layout: { panelWidth: 38, tickerWidth: 26, collapsed: [] },
      height: 50,
    });
    log.append(sub("r1", "running", "worker"));
    await setup.renderOnce();
    const rows = (await frame()).split("\n").map((l) => l.slice(-37));
    const row = rows.find((l) => l.includes("worker"));
    // inner = 38 - 9 = 29 cells after the 5-cell left pad, then 2 on the right and the scrollbar.
    expect(row?.slice(5, 35).trimEnd().length).toBeLessThanOrEqual(29);
    expect(row?.slice(34, 36).trim()).toBe("");
  });
});
