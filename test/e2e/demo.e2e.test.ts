import { afterEach, test } from "bun:test";
import { join } from "node:path";
import { EXIT_MARK, RigPane } from "./tmux.ts";

let pane: RigPane | undefined;
afterEach(() => pane?.kill());

test("a message sent while the demo works is read and gets a reaction", async () => {
  pane = RigPane.start({ entry: join(import.meta.dir, "..", "..", "scripts", "demo.ts") });
  await pane.waitFor((s) => s.includes("Ask Claude") && !s.includes("starting"));
  pane.type("Fix the rounding");
  pane.keys("Enter");
  await pane.waitFor((s) => s.includes("✓✓ read"));
  pane.type("Thanks for the help!");
  pane.keys("Enter");
  await pane.waitFor((s) => s.includes("🎉"));
}, 30_000);

test("a message sent while the demo works can be edited, then sent now", async () => {
  pane = RigPane.start({ entry: join(import.meta.dir, "..", "..", "scripts", "demo.ts") });
  await pane.waitFor((s) => s.includes("Ask Claude") && !s.includes("starting"));
  pane.type("Fix the rounding");
  pane.keys("Enter");
  // The long step: nothing sent now is read before it ends.
  await pane.waitFor((s) => s.includes("bun test"));
  pane.type("Add a tset");
  pane.keys("Enter");
  await pane.waitFor((s) => s.includes("send now · edit · cancel"));
  pane.keys("Up");
  await pane.waitFor((s) => !s.includes("send now · edit") && s.includes("›  Add a tset"));
  for (let i = 0; i < 4; i++) pane.keys("BSpace");
  pane.type("test!");
  pane.keys("C-x");
  await pane.waitFor((s) => s.includes("ctrl+s send now"));
  pane.keys("C-s");
  await pane.waitFor((s) => s.includes("🎉") && s.includes("Add a test!"));
}, 30_000);

test("the demo starts, plays a scene and quits", async () => {
  pane = RigPane.start({ entry: join(import.meta.dir, "..", "..", "scripts", "demo.ts") });
  await pane.waitFor((s) => s.includes("Ask Claude") && !s.includes("starting"));
  await pane.waitFor((s) => s.includes("24%") && s.includes("41%"));
  await pane.waitFor((s) => s.includes("2 memories to review"));
  pane.type("/housekeeping");
  pane.keys("Enter");
  await pane.waitFor((s) => s.includes("Totals are rounded once"));
  // A key pressed before the memory could be read is ignored.
  await Bun.sleep(600);
  pane.type("a");
  await pane.waitFor((s) => s.includes("1 to review") && s.includes("Saved round-totals-once.md"));
  pane.keys("Escape");
  await pane.waitFor((s) => !s.includes("1 to review"));
  pane.type("Fix the rounding");
  pane.keys("Enter");
  await pane.waitFor((s) => s.includes("fresh start") && s.includes("add a sale price"), {
    timeoutMs: 20_000,
  });
  pane.keys("C-c");
  pane.keys("C-c");
  await pane.waitFor((s) => s.includes(`${EXIT_MARK}0`));
}, 30_000);
