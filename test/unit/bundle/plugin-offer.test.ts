import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  declinePluginOffer,
  installPlugins,
  OFFERED_PLUGINS,
  pluginOfferPath,
  pluginOfferText,
  pluginsToOffer,
} from "../../../src/bundle/plugin-offer.ts";
import type { ClaudeRun } from "../../../src/platform/run.ts";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "rig-offer-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

type Reply = { exitCode?: number; stdout?: string; stderr?: string };

/** Answers by the args joined with spaces; records every call. Unknown calls succeed empty. */
function fakeRun(replies: Record<string, Reply> = {}) {
  const calls: string[] = [];
  const run: ClaudeRun = async (args) => {
    const key = args.join(" ");
    calls.push(key);
    const r = replies[key] ?? {};
    return { exitCode: r.exitCode ?? 0, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  };
  return { run, calls };
}

const listed = (...ids: string[]) =>
  JSON.stringify(ids.map((id) => ({ id, version: "1.0.0", scope: "user", enabled: false })));
const marketplaces = (...names: string[]) =>
  JSON.stringify(names.map((name) => ({ name, source: "github", repo: `x/${name}` })));

const ALL = ["planning-with-files@planning-with-files", "marketing-skills@marketingskills"];
const LIST = "plugin list --json";
const MARKETS = "plugin marketplace list --json";

describe("pluginsToOffer", () => {
  test("the two plugins /do calls, with their marketplaces", () => {
    expect(OFFERED_PLUGINS).toEqual([
      {
        id: "planning-with-files@planning-with-files",
        name: "planning-with-files",
        marketplace: "planning-with-files",
        source: "OthmanAdi/planning-with-files",
      },
      {
        id: "marketing-skills@marketingskills",
        name: "marketing-skills",
        marketplace: "marketingskills",
        source: "coreyhaines31/marketingskills",
      },
    ]);
  });

  test("all installed (enabled or not): nothing to offer", async () => {
    const { run, calls } = fakeRun({ [LIST]: { stdout: listed("other@x", ...ALL) } });
    expect(await pluginsToOffer({ home, run })).toEqual([]);
    expect(calls).toEqual([LIST]);
  });

  test("one missing: exactly that one", async () => {
    const { run } = fakeRun({
      [LIST]: { stdout: listed("planning-with-files@planning-with-files") },
    });
    const missing = await pluginsToOffer({ home, run });
    expect(missing.map((p) => p.id)).toEqual(["marketing-skills@marketingskills"]);
  });

  test("declined before: no ask, and claude is not even run", async () => {
    declinePluginOffer(home);
    const { run, calls } = fakeRun({ [LIST]: { stdout: "[]" } });
    expect(await pluginsToOffer({ home, run })).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("plugin list fails or prints no array: skipped, logged only", async () => {
    const logs: string[] = [];
    const log = (m: string) => void logs.push(m);
    const failed = fakeRun({ [LIST]: { exitCode: 1, stderr: "boom\n" } });
    expect(await pluginsToOffer({ home, run: failed.run, log })).toEqual([]);
    const garbled = fakeRun({ [LIST]: { stdout: "not json" } });
    expect(await pluginsToOffer({ home, run: garbled.run, log })).toEqual([]);
    const object = fakeRun({ [LIST]: { stdout: "{}" } });
    expect(await pluginsToOffer({ home, run: object.run, log })).toEqual([]);
    expect(logs).toHaveLength(3);
    expect(logs[0]).toContain("boom");
  });
});

describe("the offer's text", () => {
  test("names the missing plugins", () => {
    expect(pluginOfferText(["planning-with-files", "marketing-skills"])).toBe(
      "/do works best with these Claude Code plugins: planning-with-files, marketing-skills. Install them now? They go to your Claude Code config (user scope).",
    );
  });
});

describe("declinePluginOffer", () => {
  test("writes { declined: true, at } to <home>/plugin-offer.json, no temp file left", () => {
    declinePluginOffer(home, new Date("2026-12-16T10:00:00.000Z"));
    expect(pluginOfferPath(home)).toBe(join(home, "plugin-offer.json"));
    expect(JSON.parse(readFileSync(pluginOfferPath(home), "utf8"))).toEqual({
      declined: true,
      at: "2026-12-16T10:00:00.000Z",
    });
    expect(readdirSync(home)).toEqual(["plugin-offer.json"]);
  });

  test("creates Rig's home when it is missing", () => {
    const nested = join(home, "new-home");
    declinePluginOffer(nested);
    expect(existsSync(pluginOfferPath(nested))).toBe(true);
  });

  test("any file there counts as declined", async () => {
    writeFileSync(pluginOfferPath(home), "garbage");
    const { run, calls } = fakeRun({ [LIST]: { stdout: "[]" } });
    expect(await pluginsToOffer({ home, run })).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe("installPlugins", () => {
  test("marketplace list once, add only the missing marketplaces, then install each at user scope", async () => {
    const { run, calls } = fakeRun({
      [MARKETS]: { stdout: marketplaces("planning-with-files") },
    });
    const notices = await installPlugins({ plugins: OFFERED_PLUGINS, run });
    expect(calls).toEqual([
      MARKETS,
      "plugin install planning-with-files@planning-with-files -s user --json",
      "plugin marketplace add coreyhaines31/marketingskills",
      "plugin install marketing-skills@marketingskills -s user --json",
    ]);
    expect(notices).toEqual([
      "Installed planning-with-files, marketing-skills. New sessions have them.",
    ]);
  });

  test("an install failure: its own notice with the last stderr line, the rest still installed", async () => {
    const { run } = fakeRun({
      [MARKETS]: { stdout: marketplaces("planning-with-files", "marketingskills") },
      "plugin install planning-with-files@planning-with-files -s user --json": {
        exitCode: 1,
        stderr: "Fetching…\nPlugin not found in marketplace.\n\n",
      },
    });
    const notices = await installPlugins({ plugins: OFFERED_PLUGINS, run });
    expect(notices).toEqual([
      "Installed marketing-skills. New sessions have them.",
      "Couldn't install planning-with-files: Plugin not found in marketplace.",
    ]);
    expect(existsSync(pluginOfferPath(home))).toBe(false);
  });

  test("a marketplace add failure skips that install; no stderr says the exit code", async () => {
    const { run, calls } = fakeRun({
      [MARKETS]: { stdout: "[]" },
      "plugin marketplace add OthmanAdi/planning-with-files": { exitCode: 3 },
    });
    const notices = await installPlugins({ plugins: OFFERED_PLUGINS.slice(0, 1), run });
    expect(calls).toEqual([MARKETS, "plugin marketplace add OthmanAdi/planning-with-files"]);
    expect(notices).toEqual(["Couldn't install planning-with-files: exit code 3."]);
  });

  test("marketplace list failing fails every plugin with its reason, nothing else runs", async () => {
    const { run, calls } = fakeRun({ [MARKETS]: { exitCode: 1, stderr: "offline" } });
    const notices = await installPlugins({ plugins: OFFERED_PLUGINS, run });
    expect(calls).toEqual([MARKETS]);
    expect(notices).toEqual([
      "Couldn't install planning-with-files: offline.",
      "Couldn't install marketing-skills: offline.",
    ]);
  });
});
