import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXIT_MARK, RigPane } from "./tmux.ts";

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

describe("persistence in tmux", () => {
  test("a bad config.toml line shows as a warning and Rig still starts", async () => {
    const home = mkdtempSync(join(tmpdir(), "rig-e2e-home-"));
    writeFileSync(join(home, "config.toml"), '[theme]\nmode = "sepia"\n');
    const pane = start({ env: { RIG_HOME: home } });
    const s = await pane.waitFor((x) => ready(x) && x.includes("config.toml line 2"));
    expect(s).toContain("! config.toml line 2: theme.mode must be one of auto, dark,");
  }, 30_000);

  test("old notes move into the project's .rig folder at start", async () => {
    const home = mkdtempSync(join(tmpdir(), "rig-e2e-home-"));
    // Outside any git repo, so the project root is this folder; real path, as process.cwd() is.
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), "rig-e2e-project-")));
    const old = join(home, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, "notes.md"), "carried over from home\n");
    const pane = start({ env: { RIG_HOME: home }, cwd });
    await pane.waitFor(ready);
    expect(readFileSync(join(cwd, ".rig", "notes.md"), "utf8")).toBe("carried over from home\n");
    expect(existsSync(join(cwd, ".rig", ".gitignore"))).toBe(true);
    expect(existsSync(join(old, "notes.md"))).toBe(false);
    expect(readFileSync(join(old, "README.md"), "utf8")).toContain(`${cwd}/.rig/`);
  }, 30_000);

  test("answered permissions are on disk after quitting", async () => {
    const pane = start({ env: { RIG_E2E_SCENARIO: "plan-and-permissions" } });
    await pane.waitFor(ready);
    pane.type("plan it");
    pane.keys("Enter");
    await pane.waitFor((x) => x.includes("permission"));
    pane.type("a");
    await pane.waitFor((x) => !x.includes("permission ·") || x.includes("plan ·"));
    pane.keys("C-c");
    pane.keys("C-c");
    await pane.waitFor((x) => x.includes(EXIT_MARK), { timeoutMs: 15_000 });
    const sessions = readdirSync(join(pane.home, "sessions"));
    expect(sessions).toHaveLength(1);
    const lines = readFileSync(
      join(pane.home, "sessions", sessions[0] as string, "events.jsonl"),
      "utf8",
    )
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l).type);
    expect(lines.slice(0, 2)).toEqual(["permission_request", "permission_outcome"]);
  }, 30_000);

  test("/resume brings back the previous run's tab after a restart", async () => {
    // resume-replay replays its transcript under this id when the session is loaded.
    const replayed = "aded52b9-5696-44b3-bb41-a60ef0953493";
    const first = start({
      env: { RIG_E2E_SCENARIO: "resume-replay", RIG_E2E_NEW_SESSION_ID: replayed },
    });
    await first.waitFor(ready);
    // A run is recorded once a tab has a prompt; an untouched launch leaves no run.
    first.type("hi");
    first.keys("Enter");
    await first.waitFor((x) => x.includes("│  hi"));
    first.keys("C-c");
    first.keys("C-c");
    await first.waitFor((x) => x.includes(EXIT_MARK), { timeoutMs: 15_000 });

    // Same RIG_HOME and directory; this run's own new session has the fake's default id, so the
    // first run's tab is not mistaken for this run's.
    const second = start({
      env: { RIG_HOME: first.home, RIG_E2E_SCENARIO: "resume-replay" },
      cwd: first.cwd,
    });
    await second.waitFor(ready);
    second.type("/resume");
    second.keys("Enter");
    await second.waitFor((x) => x.includes("resume") && x.includes("1 tab"));
    second.keys("Enter");
    await second.waitFor((x) => x.includes("Explore subagent") && !x.includes("resume"));
  }, 40_000);
});
