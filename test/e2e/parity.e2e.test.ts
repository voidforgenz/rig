import { afterEach, describe, expect, test } from "bun:test";
import { RigPane } from "./tmux.ts";

const panes: RigPane[] = [];
afterEach(() => {
  for (const pane of panes.splice(0)) pane.kill();
});

function start(opts: Parameters<typeof RigPane.start>[0] = {}): RigPane {
  const pane = RigPane.start(opts);
  panes.push(pane);
  return pane;
}

const ready = (s: string) =>
  s.includes("Ask Claude, or type / for commands") && !s.includes("starting");

describe("parity in tmux", () => {
  test("a question docks with its choices; a digit answers it", async () => {
    const pane = start({ env: { RIG_E2E_SCENARIO: "question" } });
    await pane.waitFor(ready);
    pane.type("ask me");
    pane.keys("Enter");
    await pane.waitFor((s) => s.includes("question") && s.includes("1. ") && s.includes("Other"));
    pane.type("1");
    await pane.waitFor((s) => !s.includes("question ·"));
  }, 30_000);

  test("after the permissions, the plan window shows the plan and a digit answers", async () => {
    const pane = start({ env: { RIG_E2E_SCENARIO: "plan-and-permissions" } });
    await pane.waitFor(ready);
    pane.type("plan it");
    pane.keys("Enter");
    for (let i = 0; i < 5; i++) {
      const s = await pane.waitFor((x) => x.includes("permission") || x.includes("plan ·"));
      if (s.includes("plan ·")) break;
      pane.type("a");
      await pane.waitFor((x) => !x.includes("permission ·") || x.includes("plan ·"));
    }
    await pane.waitFor((s) => s.includes("plan ·") && s.includes("[1] "));
    pane.type("1");
    await pane.waitFor((s) => !s.includes("plan ·"));
  }, 30_000);

  test("ctrl+n opens a new tab; alt+1 and alt+right switch between tabs", async () => {
    const pane = start();
    await pane.waitFor(ready);
    pane.keys("C-n");
    await pane.waitFor((s) => s.includes("new tab") && s.includes("New session"));
    pane.keys("Enter");
    await pane.waitFor((s) => s.includes("2 claude") && !s.includes("new tab"));
    pane.type("in tab two");
    pane.keys("Enter");
    await pane.waitFor((s) => s.includes("│  in tab two"));
    pane.keys("M-1");
    await pane.waitFor((s) => !s.includes("│  in tab two"));
    pane.keys("M-Right");
    await pane.waitFor((s) => s.includes("│  in tab two"));
  }, 30_000);

  test("a finished task list offers a fresh start; y continues with the draft in the same tab", async () => {
    const pane = start({ env: { RIG_E2E_SCENARIO: "fresh-start" } });
    await pane.waitFor(ready);
    pane.type("build it");
    pane.keys("Enter");
    await pane.waitFor(
      (s) =>
        s.includes("fresh start") &&
        s.includes("Continue the widget: write its docs next.") &&
        s.includes("y yes · n no · e edit"),
    );
    pane.type("y");
    const s = await pane.waitFor(
      (x) =>
        !x.includes("fresh start") &&
        x.includes("│  Continue the widget: write its docs next.") &&
        x.includes("Starting on the docs."),
    );
    expect(s).not.toContain("│  build it");
    expect(s).not.toContain("2 claude");
  }, 30_000);

  test("shift+tab cycles the permission mode", async () => {
    const pane = start();
    const first = await pane.waitFor((s) => ready(s) && /Manual|Auto/.test(s));
    const before = first.includes(" Manual ") ? "Manual" : "Auto";
    pane.keys("BTab");
    await pane.waitFor((s) => !s.includes(` ${before} `));
  }, 30_000);

  test("typing / lists commands; rig's own are tagged", async () => {
    const pane = start();
    await pane.waitFor(ready);
    pane.type("/hand");
    await pane.waitFor(
      (s) => s.includes("/handoff") && s.includes("rig") && s.includes("tab complete"),
    );
    pane.keys("Tab");
    await pane.waitFor((s) => s.includes("›  /handoff "));
  }, 30_000);
});
