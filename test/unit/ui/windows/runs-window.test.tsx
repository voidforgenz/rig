import { describe, expect, test } from "bun:test";
import type { RunSummary } from "../../../../src/persist/run-summaries.ts";
import { whenLabel } from "../../../../src/ui/windows/when.ts";
import { mountApp } from "../../../support/ui.tsx";

const NOW = new Date(2026, 10, 10, 12, 0).getTime();
const at = (day: number, h: number, m: number) => new Date(2026, 10, day, h, m).getTime();

function summary(
  id: string,
  line: string,
  when: number,
  tabs: Array<{ sid: string; line: string; loops?: number; earlier?: string[] }>,
  openLoops = 0,
): RunSummary {
  return {
    run: {
      v: 1,
      id,
      cwd: "/p",
      pid: 1,
      startedAt: when,
      updatedAt: when,
      tabs: tabs.map((t) => ({
        sessionId: t.sid,
        earlier: t.earlier ?? [],
        lastActiveAt: when,
      })),
    },
    line,
    openLoops,
    tabs: tabs.map((t) => ({
      tab: { sessionId: t.sid, earlier: t.earlier ?? [], lastActiveAt: when },
      line: t.line,
      openLoops: t.loops ?? 0,
      earlier: (t.earlier ?? []).map((sessionId) => ({ sessionId, line: `old ${sessionId}` })),
    })),
  };
}

const RUNS = [
  summary(
    "r2",
    "Finishing the release: visual check passed, close-out left",
    at(10, 9, 12),
    [
      { sid: "a", line: "Release close-out", loops: 2, earlier: ["a0"] },
      { sid: "b", line: "Review the diff" },
      { sid: "c", line: "Spec notes" },
    ],
    2,
  ),
  summary("r1", "Comparing observer models on the eval windows", at(9, 16, 40), [
    { sid: "d", line: "Observer eval" },
  ]),
];

async function openRuns(runs: RunSummary[] | Error = RUNS) {
  const m = await mountApp({ runs, now: () => NOW });
  await m.setup.mockInput.typeText("/resume");
  m.setup.mockInput.pressEnter();
  await m.frameWhere((f) => f.includes("resume"));
  return m;
}

describe("whenLabel", () => {
  test("today, yesterday, a weekday within the week, then a date", () => {
    expect(whenLabel(at(10, 9, 12), NOW)).toBe("today 09:12");
    expect(whenLabel(at(9, 16, 40), NOW)).toBe("yesterday 16:40");
    expect(whenLabel(at(6, 11, 5), NOW)).toBe("Friday 11:05");
    expect(whenLabel(at(1, 8, 0), NOW)).toBe("1 Nov 08:00");
  });
});

describe("/resume runs window", () => {
  test("two-line rows, the newest preselected, and the footer", async () => {
    const { frame } = await openRuns();
    const f = await frame();
    expect(f).toContain("resume");
    expect(f).toContain("› Finishing the release: visual check passed, close-out left");
    expect(f).toContain("today 09:12 · 3 tabs · 2 open loops");
    expect(f).toContain("Comparing observer models on the eval windows");
    expect(f).toContain("yesterday 16:40 · 1 tab");
    expect(f).not.toContain("1 tab ·");
    expect(f).toContain("enter restore · → tabs · f fresh start");
  });

  test("Enter restores the selected run", async () => {
    const { setup, calls } = await openRuns();
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    expect(calls.runRestores).toEqual(["r1"]);
  });

  test("f restores with a fresh start from the run", async () => {
    const { setup, calls } = await openRuns();
    await setup.mockInput.typeText("f");
    expect(calls.freshStarts).toEqual([["r2", undefined]]);
  });

  test("with no runs, it says so", async () => {
    const { frame } = await openRuns([]);
    expect(await frame()).toContain("No earlier runs in this project yet.");
  });

  test("a listing error shows in the window", async () => {
    const { frameWhere } = await openRuns(new Error("disk gone"));
    expect(await frameWhere((f) => f.includes("disk gone"))).toContain("disk gone");
  });

  test("→ shows the tabs and their earlier sessions; Enter on a tab restores it", async () => {
    const { setup, calls, frame } = await openRuns();
    setup.mockInput.pressArrow("right");
    const f = await frame();
    expect(f).toContain("› Release close-out");
    expect(f).toContain("today 09:12 · 2 open loops");
    expect(f).toContain("old a0");
    expect(f).toContain("Review the diff");
    expect(f).toContain("enter restore · ← runs · f fresh start");
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    expect(calls.tabRestores).toEqual([["r2", 1]]);
  });

  test("Enter on an earlier session resumes it", async () => {
    const { setup, calls } = await openRuns();
    setup.mockInput.pressArrow("right");
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    expect(calls.resumes).toEqual(["a0"]);
  });

  test("f on a tab starts a fresh start from that tab", async () => {
    const { setup, calls } = await openRuns();
    setup.mockInput.pressArrow("right");
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressArrow("down");
    await setup.mockInput.typeText("f");
    expect(calls.freshStarts).toEqual([["r2", 1]]);
  });

  test("f on an earlier session starts a fresh start from that session", async () => {
    const { setup, calls } = await openRuns();
    setup.mockInput.pressArrow("right");
    setup.mockInput.pressArrow("down");
    await setup.mockInput.typeText("f");
    expect(calls.freshStarts).toEqual([]);
    expect(calls.sessionFreshStarts).toEqual(["a0"]);
  });

  test("← and Esc go back to the runs; Esc then closes", async () => {
    const { setup, frame, pressEsc } = await openRuns();
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressArrow("right");
    expect(await frame()).toContain("› Observer eval");
    setup.mockInput.pressArrow("left");
    expect(await frame()).toContain("› Comparing observer models");
    setup.mockInput.pressArrow("right");
    pressEsc();
    const back = await frame();
    expect(back).toContain("resume");
    expect(back).toContain("› Comparing observer models");
    pressEsc();
    // The start screen's own "/resume to pick one" stays; the window's cursor row is gone.
    expect(await frame()).not.toContain("› Comparing observer models");
  });
});
