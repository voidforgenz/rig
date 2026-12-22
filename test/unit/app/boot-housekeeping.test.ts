import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { start, stopRigs } from "../../support/boot.ts";

afterEach(stopRigs);

const temp = () => mkdtempSync(join(tmpdir(), "rig-hk-boot-"));

test("Rig starts with housekeeping off and makes no folder for it", async () => {
  const home = temp();
  const asked: unknown[] = [];
  const { frameWhere, rig } = await start("normal-turn", home, {
    askHousekeeping: async (q) => {
      asked.push(q);
      return { text: "", usd: 0 };
    },
  });
  await frameWhere((f) => f.includes("next up"));
  await rig.tabs.controllers()[0]?.prompt("hi", []);
  expect(existsSync(join(home, "housekeeping"))).toBe(false);
  await rig.shutdown.run();
  expect(asked).toEqual([]);
});

test("turned on from its window, it notes this tab's session and nothing else", async () => {
  const home = temp();
  const claude = temp();
  mkdirSync(join(claude, "projects"));
  const { frameWhere, setup, rig } = await start("normal-turn", home, {
    askHousekeeping: async () => ({ text: "", usd: 0 }),
    env: { RIG_HOME: home, CLAUDE_CONFIG_DIR: claude },
  });
  await frameWhere((f) => f.includes("next up"));
  await rig.tabs.controllers()[0]?.prompt("hi", []);
  await setup.mockInput.typeText("/housekeeping");
  setup.mockInput.pressEnter();
  await frameWhere((f) => f.includes("y turn on"));
  await setup.mockInput.typeText("y");
  await frameWhere((f) => f.includes("Nothing to review"));
  const id = rig.tabs.controllers()[0]?.sessionId;
  expect(readdirSync(join(home, "housekeeping", "sessions"))).toEqual([`${id}.json`]);
});

test("a proposal from an earlier run is on the start screen", async () => {
  const home = temp();
  const dir = join(home, "housekeeping");
  mkdirSync(join(dir, "proposals"), { recursive: true });
  writeFileSync(join(dir, "settings.json"), '{"v":1,"on":true,"paused":false}');
  const memory = { name: "x", type: "project", description: "X", body: "x" };
  const proposal = { v: 1, id: "p1", ...memory, status: "waiting", at: Date.now() };
  writeFileSync(
    join(dir, "proposals", "p1.json"),
    JSON.stringify({ ...proposal, project: "/repo", dir: "/memory" }),
  );
  const { frameWhere } = await start("normal-turn", home, {
    askHousekeeping: async () => ({ text: "", usd: 0 }),
  });
  expect(await frameWhere((f) => f.includes("to review"))).toContain("1 memory to review");
});
