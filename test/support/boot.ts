import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestRenderer } from "@opentui/core/testing";
import { type BootOptions, boot } from "../../src/app/boot.tsx";
import { FakeAgent, fakeFromFixture } from "./fake-agent.ts";
import { type FakeRunner, fakeRunner } from "./fake-runner.ts";

const cleanups: Array<() => void | Promise<void>> = [];

/** Runs `fn` with the next `stopRigs`: for a test that boots Rig without `start`. */
export const onStop = (fn: () => void | Promise<void>): void => void cleanups.push(fn);

/**
 * Ends every Rig `start` made: each test file passes it to `afterEach`. Awaited, as a shutdown still
 * running restores the console under the next test's boot.
 */
export async function stopRigs(): Promise<void> {
  for (const fn of cleanups.splice(0)) await fn();
}

/** Starts Rig on a fake agent and a test renderer; it is shut down after the test. */
export async function start(
  fixture: Parameters<typeof fakeFromFixture>[0] | FakeAgent = "normal-turn",
  rigHome = mkdtempSync(join(tmpdir(), "rig-home-")),
  more: Omit<Partial<BootOptions>, "runner"> & { runner?: FakeRunner } = {},
) {
  // Sections start collapsed on a first launch; these tests read their bodies.
  const layoutFile = join(rigHome, "layout.json");
  if (!existsSync(layoutFile)) {
    writeFileSync(layoutFile, JSON.stringify({ panelWidth: 58, collapsed: [] }));
  }
  const fake = fixture instanceof FakeAgent ? fixture : fakeFromFixture(fixture);
  const setup = await createTestRenderer({ width: 120, height: 70, exitOnCtrlC: false });
  const exits: number[] = [];
  const runner = more.runner ?? fakeRunner();
  const rig = await boot({
    launch: fake.launch,
    cwd: "/repo",
    env: { RIG_HOME: rigHome },
    renderer: setup.renderer,
    exit: (code) => void exits.push(code),
    installSignals: false,
    runner,
    // The fake runner stands in for the Mac's, whatever machine the tests run on.
    platform: "darwin",
    ...more,
  });
  cleanups.push(() => rig.shutdown.run());
  const frameWhere = async (predicate: (f: string) => boolean, waitMs = 3000) => {
    const deadline = Date.now() + waitMs;
    for (;;) {
      await setup.renderOnce();
      const f = setup.captureCharFrame();
      if (predicate(f) || Date.now() > deadline) return f;
      await Bun.sleep(5);
    }
  };
  return { fake, setup, rig, exits, frameWhere, runner };
}

export const tempProject = () => mkdtempSync(join(tmpdir(), "rig-project-"));
