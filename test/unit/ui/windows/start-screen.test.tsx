import { describe, expect, test } from "bun:test";
import type { RunSummary } from "../../../../src/persist/run-summaries.ts";
import { mountApp, SID } from "../../../support/ui.tsx";

const NOW = new Date(2026, 10, 10, 12, 0).getTime();
const settle = () => Bun.sleep(10);

function hex(rgba: { buffer: ArrayLike<number> } | undefined): string | undefined {
  const b = rgba?.buffer;
  if (!b) return undefined;
  return `#${[b[0], b[1], b[2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`;
}

const span = (app: Awaited<ReturnType<typeof mountApp>>, text: string) =>
  app.setup
    .captureSpans()
    .lines.flatMap((l) => l.spans)
    .find((s) => s.text.includes(text));

function run(id: string, line: string, hoursAgo: number): RunSummary {
  const when = NOW - hoursAgo * 3_600_000;
  const tab = { sessionId: `s-${id}`, earlier: [], lastActiveAt: when };
  return {
    run: { v: 1, id, cwd: "/p", pid: 1, startedAt: when, updatedAt: when, tabs: [tab] },
    line,
    openLoops: 0,
    tabs: [{ tab, line, openLoops: 0, earlier: [] }],
  };
}

const GIT = { branch: "main", detached: false, files: 3, added: 1, deleted: 0 };
const base = { now: () => NOW, git: GIT, project: "acme-api" };

async function start(opts: Parameters<typeof mountApp>[0] = {}) {
  const app = await mountApp({ ...base, ...opts });
  await settle();
  return { app, f: await app.frame() };
}

describe("start screen", () => {
  test("project line, loops and recent runs with their ages", async () => {
    const { app, f } = await start({
      loops: ["ship the tax fix", "rename the helper"],
      runs: [run("a", "Tax fix landed", 2), run("b", "Observer eval", 30)],
    });
    expect(f).toContain("acme-api · main · 3 uncommitted files");
    expect(f).toContain("next up   from .rig/open-loops.md");
    expect(f).toContain("▸ ship the tax fix");
    expect(f).toContain("▸ rename the helper");
    expect(f).toContain("recent runs   /resume to pick one");
    const row = f.split("\n").find((l) => l.includes("Tax fix landed")) ?? "";
    expect(row).toContain("2h ago");
    expect(f).toContain("Observer eval");
    expect(f).toContain("30h ago");
    expect(hex(span(app, "next up")?.fg)).toBe(app.theme.fg);
    const loopLine = app.setup
      .captureSpans()
      .lines.find((l) => l.spans.some((s) => s.text.includes("ship the tax fix")));
    expect(hex(loopLine?.spans.find((s) => s.text.includes("▸"))?.fg)).toBe(app.theme.you);
    expect(hex(span(app, "2h ago")?.fg)).toBe(app.theme.muted);
    expect(hex(span(app, "/resume to pick one")?.fg)).toBe(app.theme.subtle);
  });

  test("one uncommitted file, none, and unknown parts are left out", async () => {
    expect((await start({ git: { ...GIT, files: 1 } })).f).toMatch(
      /acme-api · main · 1 uncommitted file\s/,
    );
    const clean = (await start({ git: { ...GIT, files: 0 } })).f;
    expect(clean).toContain("acme-api · main");
    expect(clean).not.toContain("uncommitted");
    const noRepo = await mountApp({ project: "acme-api", now: () => NOW });
    const f = await noRepo.frame();
    expect(f).toContain("acme-api\n".trimEnd());
    expect(f).not.toContain(" · main");
  });

  test("the three empty texts", async () => {
    const { f } = await start();
    expect(f).toContain("nothing open");
    expect(f).toContain("no earlier runs here yet");
  });

  test("loading… shows until the runs arrive", async () => {
    let arrive: (runs: RunSummary[]) => void = () => {};
    const app = await mountApp({ ...base, runs: new Promise((resolve) => (arrive = resolve)) });
    expect(await app.frame()).toContain("loading…");
    arrive([run("a", "Tax fix landed", 1)]);
    await settle();
    const f = await app.frame();
    expect(f).not.toContain("loading…");
    expect(f).toContain("Tax fix landed");
  });

  test("only the first five loops and the newest three runs, asked for once", async () => {
    const loops = ["l1", "l2", "l3", "l4", "l5", "l6"].map((l) => `loop ${l}`);
    const runs = [1, 2, 3, 4, 5].map((n) => run(`r${n}`, `recap ${n}`, n));
    const { app, f } = await start({ loops, runs });
    expect(f).toContain("loop l5");
    expect(f).not.toContain("loop l6");
    expect(f).toContain("recap 3");
    expect(f).not.toContain("recap 4");
    expect(app.calls.runLimits).toEqual([3]);
    await app.setup.mockInput.typeText("x");
    await app.frame();
    for (let i = 0; i < 2; i++) app.setup.mockInput.pressBackspace();
    await app.frame();
    expect(app.calls.runLimits).toEqual([3]);
  });

  test("typing hides it and clearing the input brings it back", async () => {
    const { app } = await start({ loops: ["ship it"] });
    await app.setup.mockInput.typeText("hi");
    expect(await app.frame()).not.toContain("next up");
    app.setup.mockInput.pressBackspace();
    app.setup.mockInput.pressBackspace();
    expect(await app.frame()).toContain("next up");
  });

  test("hidden once the transcript has items", async () => {
    const { app } = await start({ loops: ["ship it"] });
    app.log.append({ type: "user_prompt", sessionId: SID, text: "hello there" });
    const f = await app.frame();
    expect(f).toContain("hello there");
    expect(f).not.toContain("next up");
  });

  test("hidden while a docked window is open", async () => {
    const { app } = await start({
      loops: ["ship it"],
      projectConfig: {
        path: "/work/.rig/config.toml",
        text: '[claude]\nmodel = "sonnet"\n',
        trusted: false,
      },
    });
    const f = await app.frame();
    expect(f).toContain("project config");
    expect(f).not.toContain("next up");
  });

  test("a loop written later shows without a restart", async () => {
    const { app } = await start();
    expect(await app.frame()).toContain("nothing open");
    app.setLoops(["fresh loop"]);
    expect(await app.frame()).toContain("▸ fresh loop");
  });

  test("long lines are clipped to the thread, not wrapped", async () => {
    const long = `loop ${"word ".repeat(40)}END`;
    const { f } = await start({ loops: [long], width: 100 });
    expect(f).not.toContain("END");
    expect(f.split("\n").filter((l) => l.includes("word word")).length).toBe(1);
  });
});
