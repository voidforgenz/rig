import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

/** A RIG_HOME where `rig init-local` has already run. */
function homeWithLocal(config?: string): string {
  const home = mkdtempSync(join(tmpdir(), "rig-e2e-home-"));
  mkdirSync(join(home, "local-claude"));
  if (config) writeFileSync(join(home, "config.toml"), config);
  return home;
}

const ready = (s: string) =>
  s.includes("Ask Claude, or type / for commands") && !s.includes("starting");

const openLocalTab = async (pane: RigPane) => {
  await pane.waitFor(ready);
  pane.type("/local");
  pane.keys("Enter");
  await pane.waitFor((s) => s.includes("local model") && s.includes("Qwen3.6-35B-A3B"));
  pane.keys("Enter");
  await pane.waitFor((s) => s.includes("2 Qwen3.6-35B-A3B local") && !s.includes("local model"));
};

describe("local profile in tmux", () => {
  test("without init-local the tab says what to run", async () => {
    const pane = start();
    await pane.waitFor(ready);
    pane.type("/local");
    pane.keys("Enter");
    await pane.waitFor((s) => s.includes("local model") && s.includes("Qwen3.6-35B-A3B"));
    pane.keys("Enter");
    const s = await pane.waitFor((x) => x.includes("rig init-local"));
    expect(s).toContain("Local profile isn't set up");
    expect(s).toMatch(/\[r\] retry/);
  }, 30_000);

  test("ctrl+n, New local session: picker, then a local tab that answers", async () => {
    const pane = start({ env: { RIG_HOME: homeWithLocal() } });
    await pane.waitFor(ready);
    pane.keys("C-n");
    await pane.waitFor((s) => s.includes("New local session"));
    pane.keys("Down");
    pane.keys("Enter");
    await pane.waitFor((s) => s.includes("local model") && s.includes("Qwen3.6-35B-A3B"));
    pane.keys("Enter");
    const s = await pane.waitFor((x) => x.includes("2 Qwen3.6-35B-A3B local"));
    expect(s).toContain("2 Qwen3.6-35B-A3B local");
    pane.type("say hi");
    pane.keys("Enter");
    const done = await pane.waitFor((x) => x.includes("BLUEFIN"));
    expect(done).not.toContain("login needed");
  }, 30_000);

  test("alt+m opens the local model picker from real terminal bytes", async () => {
    const pane = start({ env: { RIG_HOME: homeWithLocal() } });
    await openLocalTab(pane);
    pane.keys("M-m");
    const s = await pane.waitFor((x) => x.includes("local model"));
    expect(s).toContain("● Qwen3.6-35B-A3B");
  }, 30_000);

  test("a local turn fills the context bar from the preset's size, with no context-length notice", async () => {
    const pane = start({ env: { RIG_HOME: homeWithLocal() } });
    await openLocalTab(pane);
    pane.type("say hi");
    pane.keys("Enter");
    const s = await pane.waitFor((x) => x.includes("BLUEFIN") && /\d+K\/66K/.test(x));
    expect(s).not.toContain("CONTEXT_LENGTH");
  }, 30_000);

  test("a hang shows the error state; r restarts and resends", async () => {
    const pane = start({
      env: {
        RIG_HOME: homeWithLocal("[local]\nfirst_output_seconds = 1\n"),
        RIG_E2E_LOCAL: "hang",
      },
    });
    await openLocalTab(pane);
    pane.type("do the thing");
    pane.keys("Enter");
    const s = await pane.waitFor((x) => x.includes("Local model stopped responding after 1s"), {
      timeoutMs: 15_000,
    });
    expect(s).toMatch(/\[r\] retry/);
    pane.type("r");
    await pane.waitFor(
      (x) => x.includes("│  do the thing") && !x.includes("Local model stopped responding"),
      { timeoutMs: 15_000 },
    );
  }, 45_000);
});
