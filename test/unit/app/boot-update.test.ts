import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UpdateStatus } from "../../../src/update/updater.ts";
import { start, stopRigs } from "../../support/boot.ts";

afterEach(stopRigs);

test("Rig starts the updater with the config's mode, shows its offer and stops it on quit", async () => {
  const home = mkdtempSync(join(tmpdir(), "rig-home-"));
  writeFileSync(join(home, "config.toml"), '[updates]\nmode = "ask"\n');
  let change: (status: UpdateStatus) => void = () => {};
  const modes: string[] = [];
  let stops = 0;
  const { rig, frameWhere } = await start("normal-turn", home, {
    updater: (o) => {
      modes.push(o.mode);
      change = o.onChange;
      return {
        status: () => ({ progress: { phase: "idle" } }),
        update: () => {},
        others: () => 0,
        stop: () => void stops++,
      };
    },
  });
  expect(modes).toEqual(["ask"]);
  change({ progress: { phase: "idle" }, offer: { version: "9.9.0", ready: false } });
  expect(await frameWhere((f) => f.includes("Rig 9.9.0 is out"))).toContain("· /update");
  await rig.shutdown.run();
  expect(stops).toBe(1);
});

test("the first frame is reported once, and what an update did is a notice", async () => {
  let shown = 0;
  const { frameWhere } = await start("normal-turn", undefined, {
    onScreen: () => void shown++,
    updateNotice: "Updated to Rig 9.9.0.",
  });
  expect(await frameWhere((f) => f.includes("Updated to Rig"))).toContain("Updated to Rig 9.9.0.");
  expect(shown).toBe(1);
});
