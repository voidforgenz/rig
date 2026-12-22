#!/usr/bin/env bun
/**
 * Smoke test of the macOS binary (`bun run build darwin-arm64` first): `bun run smoke:binary`.
 * `--no-turn` runs every check but the real Claude turn, which costs a paid request.
 *
 * A binary signed with the hardened runtime must verify, and RIG_SIGN_IDENTITY must name the identity
 * the build used: the grammar probe is signed the same way so its grammars load under that runtime.
 *
 * 1. Grammars: a probe built with the release options highlights every extra language from the
 *    embedded files.
 * 2. `rig init-local` through the binary.
 * 3. The TUI, outside tmux in a pseudo-terminal, in a copy of ~/.rig/sample-project holding a .env
 *    and a bunfig.toml the binary must ignore: first screen, an adapter child of the same binary,
 *    one real Claude turn (not with --no-turn), ctrl+c twice, exit 0, no process it started left,
 *    no grammar error in Rig's debug log.
 * 4. The bundled skills: the run unpacked them to `<RIG_HOME>/bundled/<hash>/`.
 *
 * RIG_HOME is a temp dir. Rig's config cannot switch the Mac observer off, so the temp home links
 * the pinned llama-server folder and the observer model from ~/.rig (read only: a missing one would
 * be fetched into the temp home, and the precheck refuses to start then).
 *
 * Outside its temp dir the smoke reads ~/.rig/sample-project (copied) and the two linked paths, and
 * it reads and then deletes only what appeared during the run: the debug and adapter logs named with
 * its pids in ~/.rig/logs (Rig writes them there whatever RIG_HOME is), and the folders in
 * ~/.claude/projects named after its temp dir. Claude Code's other state (~/.claude.json, history)
 * is Claude Code's and is left alone.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { LLAMA_PIN } from "../src/runner/binary.ts";
import { DEFAULT_OBSERVER_MODEL } from "../src/runner/model-id.ts";
import { PINNED_MODELS } from "../src/runner/model-store.ts";
import { buildConfig, parseTargets, withoutBunLeftovers } from "./build-lib.ts";
import {
  IDENTITY_VAR,
  prepareSignedOpentui,
  type Run,
  signDarwin,
  signingFromEnv,
} from "./sign-lib.ts";
import {
  claudeProjectDirs,
  hardenedRuntime,
  newRunLogs,
  parseSmokeArgs,
  teamIdentifier,
} from "./smoke-lib.ts";

const root = join(import.meta.dir, "..");
const { turn } = parseSmokeArgs(process.argv.slice(2));
const signing = signingFromEnv(process.env);
const [target] = parseTargets(["darwin-arm64"]);
if (!target) throw new Error("no darwin-arm64 target");
const binary = join(root, "dist", target.file);
const realHome = join(homedir(), ".rig");
const observerFile = PINNED_MODELS[DEFAULT_OBSERVER_MODEL]?.file ?? "";
const llamaDir = `llama-${LLAMA_PIN.tag}`;
const logsDir = join(realHome, "logs");
const projectsDir = join(homedir(), ".claude", "projects");
const list = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);

const READY = "Ask Claude, or type / for commands";
/** "pineapple" backwards: in the reply, never in the prompt. */
const ANSWER = "ELPPAENIP";
const PROMPT =
  "Reply with a python code block holding one line, print('hi'), then on its own line the word " +
  "pineapple spelled backwards in capital letters. Use no tools.";

function fail(message: string): never {
  throw new Error(message);
}

function check(ok: boolean, label: string): void {
  if (!ok) fail(label);
  console.log(`ok  ${label}`);
}

if (process.platform !== "darwin" || process.arch !== "arm64") fail("needs an Apple Silicon Mac");
if (!existsSync(binary)) fail(`${binary} is missing: run \`bun run build darwin-arm64\` first`);
for (const need of [
  join(realHome, "bin", llamaDir, ".rig-installed"),
  join(realHome, "bin", llamaDir, "llama-server"),
  join(realHome, "models", observerFile),
]) {
  if (!existsSync(need)) fail(`${need} is missing: start Rig from source once so it downloads`);
}

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "rig-smoke-")));
const home = join(tmp, "home");
const work = join(tmp, "work");
/** Every pid the smoke started or saw below one it started, with its command line. */
const seen = new Map<number, string>();
/** The supervisor and the Rig it runs: the pids in their log file names. */
const pids: number[] = [];
/** What the shared folders held before the run; only names added since can be the run's. */
const logsBefore = new Set(list(logsDir));
const projectsBefore = new Set(list(projectsDir));

/** `pid ppid command` for every process. */
function processes(): Array<{ pid: number; ppid: number; command: string }> {
  const out = Bun.spawnSync(["ps", "-A", "-ww", "-o", "pid=,ppid=,command="]).stdout.toString();
  return out
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter((m): m is RegExpMatchArray => m !== null)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] ?? "" }));
}

/** Records `pid` and everything below it that runs now. */
function track(pid: number): void {
  const all = processes();
  const queue = [pid];
  while (queue.length > 0) {
    const p = queue.shift() as number;
    const row = all.find((r) => r.pid === p);
    if (row && !seen.has(p)) seen.set(p, row.command);
    for (const child of all.filter((r) => r.ppid === p)) queue.push(child.pid);
  }
}

/** Pids from `seen` still running the same command (a reused pid runs something else). */
function leftovers(): number[] {
  const now = new Map(processes().map((r) => [r.pid, r.command]));
  return [...seen].filter(([pid, command]) => now.get(pid) === command).map(([pid]) => pid);
}

const ESC = "\x1b";
const BEL = "\x07";
/** Terminal escapes: OSC, CSI, DCS-style strings, charset and keypad switches. */
const ESCAPES = [
  `${ESC}\\][^${BEL}${ESC}]*(${BEL}|${ESC}\\\\)`,
  `${ESC}\\[[0-?]*[ -/]*[@-~]`,
  `${ESC}[PX^_][\\s\\S]*?${ESC}\\\\`,
  `${ESC}[()][A-Z0-9]`,
  `${ESC}[=>78]`,
].map((source) => new RegExp(source, "g"));

/** The text of the terminal output. */
const stripAnsi = (s: string) => ESCAPES.reduce((text, re) => text.replace(re, ""), s);

async function until(what: string, test: () => boolean, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) fail(`timed out after ${ms / 1000}s waiting for ${what}`);
    await Bun.sleep(100);
  }
}

/** The env the binary gets: outside tmux, no Rig control variables, the temp home, debug on. */
function smokeEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const name of [
    "TMUX",
    "TMUX_PANE",
    "RIG_SUPERVISED",
    "RIG_RELOAD_FILE",
    "RIG_RESTORE_RUN",
  ]) {
    delete env[name];
  }
  delete env.RIG_ADAPTER;
  return { ...env, RIG_HOME: home, RIG_DEBUG: "1", COLORTERM: "truecolor", TERM: "xterm-256color" };
}

const exec: Run = (cmd) => {
  const out = Bun.spawnSync(cmd, { stdin: "ignore" });
  return {
    exitCode: out.exitCode ?? 1,
    stdout: out.stdout.toString(),
    stderr: out.stderr.toString(),
  };
};

/** `codesign -dv` of a file: what it prints on stderr. */
const display = (file: string) => exec(["codesign", "-dv", file]).stderr;
/** The binary's team when it is signed with the hardened runtime, set by signature(). */
let team: string | undefined;

/**
 * A binary signed with the hardened runtime: its signature verifies (strict), and RIG_SIGN_IDENTITY
 * must be set so the grammar probe is signed the same way.
 */
function signature(): void {
  const shown = display(binary);
  if (!hardenedRuntime(shown)) {
    if (signing)
      fail(`${IDENTITY_VAR} is set but ${binary} is not signed: run the signed build first`);
    return;
  }
  if (!signing) {
    fail(
      `${binary} is signed with the hardened runtime, so the grammar probe must be signed the same ` +
        `way: run again with ${IDENTITY_VAR} set to the identity the build used`,
    );
  }
  team = teamIdentifier(shown);
  const out = exec(["codesign", "--verify", "--strict", "--verbose=2", binary]);
  console.log(`    ${out.stderr.trim().split("\n").join("\n    ")}`);
  check(out.exitCode === 0, `the binary's signature verifies (codesign --verify --strict)`);
}

async function grammarProbe(): Promise<void> {
  const outfile = join(tmp, "grammar-probe");
  const darwin = target as NonNullable<typeof target>;
  let opentuiDir: string | undefined;
  if (signing) {
    opentuiDir = join(tmp, "opentui");
    mkdirSync(opentuiDir);
    prepareSignedOpentui(darwin, root, opentuiDir, signing.identity, exec);
  }
  const config = buildConfig(darwin, root, {
    entry: join(import.meta.dir, "smoke-grammar-probe.ts"),
    outfile,
    opentuiDir,
  });
  let built: Bun.BuildOutput;
  try {
    built = await withoutBunLeftovers(process.cwd(), () => Bun.build(config));
  } catch (error) {
    fail(`grammar probe build failed: ${error}`);
  }
  if (!built.success) fail(`grammar probe build failed: ${built.logs.join("\n")}`);
  if (signing) {
    signDarwin(
      outfile,
      { RIG_SIGN_IDENTITY: signing.identity },
      {
        run: exec,
        log: () => {},
        entitlements: join(root, "packaging", "entitlements.plist"),
        workDir: tmp,
      },
    );
    const probe = display(outfile);
    check(
      hardenedRuntime(probe) && team !== undefined && teamIdentifier(probe) === team,
      `grammar probe signed like the binary (hardened runtime, team ${team})`,
    );
  }
  const run = Bun.spawnSync([outfile], { cwd: tmp, env: smokeEnv(), timeout: 30_000 });
  const line = run.stdout.toString().trim().split("\n").at(-1) ?? "";
  console.log(`    probe: ${line}`);
  const report = JSON.parse(line || "{}") as { paths?: string[] };
  check(
    (report.paths ?? []).length > 0 && (report.paths ?? []).every((p) => p.startsWith("/$bunfs/")),
    "grammar files are embedded ($bunfs paths)",
  );
  check(run.exitCode === 0, "every extra grammar highlights its sample inside a binary");
}

function initLocal(): void {
  const initHome = join(tmp, "init-home");
  mkdirSync(initHome);
  const first = Bun.spawnSync([binary, "init-local"], {
    cwd: initHome,
    env: { ...smokeEnv(), RIG_HOME: initHome },
    timeout: 30_000,
  });
  check(
    first.exitCode === 0 &&
      first.stdout.toString().includes("local-claude") &&
      existsSync(join(initHome, "local-claude", "CLAUDE.md")),
    "rig init-local scaffolds local-claude and exits 0",
  );
  const again = Bun.spawnSync([binary, "init-local"], {
    cwd: initHome,
    env: { ...smokeEnv(), RIG_HOME: initHome },
    timeout: 30_000,
  });
  check(
    again.exitCode === 1 && again.stderr.toString().includes("already exists"),
    "rig init-local a second time exits 1 with 'already exists'",
  );
}

/** A .env and a bunfig.toml that would show if loaded; source Bun does load them (the control). */
function plantProjectConfig(): void {
  cpSync(join(realHome, "sample-project"), work, { recursive: true });
  writeFileSync(join(work, ".env"), "RIG_COLOR=256\n");
  writeFileSync(join(work, "bunfig.toml"), 'preload = ["./bunfig-preload.ts"]\n');
  writeFileSync(
    join(work, "bunfig-preload.ts"),
    'require("node:fs").writeFileSync(require("node:path").join(process.cwd(), "bunfig-ran"), "");\n',
  );
  writeFileSync(join(work, "control.ts"), "console.log(process.env.RIG_COLOR ?? '');\n");
  const control = Bun.spawnSync([process.execPath, "control.ts"], { cwd: work, env: smokeEnv() });
  check(
    control.stdout.toString().trim() === "256" && existsSync(join(work, "bunfig-ran")),
    "control: Bun from source loads this folder's .env and bunfig.toml",
  );
  rmSync(join(work, "bunfig-ran"));
  rmSync(join(work, "control.ts"));
}

/**
 * The temp home: links to the pinned llama-server folder and the observer model, inside real temp
 * `bin` and `models` folders, so nothing Rig writes there can reach ~/.rig.
 */
function plantHome(): void {
  mkdirSync(join(home, "bin"), { recursive: true });
  mkdirSync(join(home, "models"), { recursive: true });
  symlinkSync(join(realHome, "bin", llamaDir), join(home, "bin", llamaDir));
  symlinkSync(join(realHome, "models", observerFile), join(home, "models", observerFile));
}

async function tui(): Promise<void> {
  let screen = "";
  const proc = Bun.spawn([binary], {
    cwd: work,
    env: smokeEnv(),
    terminal: {
      cols: 140,
      rows: 45,
      data: (_t, data) => {
        screen += new TextDecoder().decode(data);
      },
    },
  });
  pids.push(proc.pid);
  seen.set(proc.pid, binary);
  const tracker = setInterval(() => track(proc.pid), 200);
  const text = () => stripAnsi(screen);
  try {
    await until("the first screen", () => text().includes(READY), 30_000);
    check(true, `first screen drawn ("${READY}")`);

    // The adapter: the same binary, a child of the Rig the supervisor started.
    let adapter: number | undefined;
    await until(
      "an adapter child of the binary",
      () => {
        const all = processes();
        const rig = all.find((r) => r.ppid === proc.pid && r.command === binary);
        if (rig && !pids.includes(rig.pid)) pids.push(rig.pid);
        adapter = rig && all.find((r) => r.ppid === rig.pid && r.command === binary)?.pid;
        return adapter !== undefined;
      },
      30_000,
    );
    check(true, `adapter child started (pid ${adapter}, ${binary} under Rig pid ${pids[1]})`);

    await Bun.sleep(3000);
    if (turn) {
      proc.terminal?.write(PROMPT);
      await Bun.sleep(300);
      proc.terminal?.write("\r");
      // The screen is drawn in diffs, so the reply is read from Claude Code's transcript instead.
      await until("Claude's answer", () => transcript().includes(ANSWER), 180_000);
      check(true, `one real Claude turn answered (${ANSWER} in Claude Code's transcript)`);
    } else {
      console.log("    --no-turn: no Claude turn");
    }

    await Bun.sleep(1000);
    // Not waiting for the "ctrl+c again to quit" hint: drawn over other text, its letters can
    // merge with what was there. The exit code below shows the second press landed.
    proc.terminal?.write("\x03");
    await Bun.sleep(500);
    proc.terminal?.write("\x03");
    const code = await Promise.race([proc.exited, Bun.sleep(20_000).then(() => "timeout")]);
    check(code === 0, `ctrl+c twice: Rig exits 0 (got ${code})`);
  } catch (error) {
    const tail = text().slice(-3000);
    console.error(`--- screen text (tail) ---\n${tail}\n---`);
    console.error(`--- Claude Code transcript (tail) ---\n${transcript().slice(-2000)}\n---`);
    track(proc.pid);
    throw error;
  } finally {
    clearInterval(tracker);
    proc.terminal?.close();
  }
  // The adapter and Claude get a grace period to stop after Rig's own exit.
  const end = Date.now() + 10_000;
  while (leftovers().length > 0 && Date.now() < end) await Bun.sleep(200);
  const left = leftovers();
  check(
    left.length === 0,
    `no process it started is left (${seen.size} seen${left.length ? `; left: ${left.join(", ")}` : ""})`,
  );
}

/** Rig's debug log for this run: no grammar or tree-sitter error, and the .env was not applied. */
function readLogs(): void {
  const rigLog = newRunLogs(logsBefore, list(logsDir), pids).find((n) => n.startsWith("rig-"));
  if (!rigLog) fail(`no new Rig debug log for pids ${pids.join(", ")} in ${logsDir}`);
  const text = readFileSync(join(logsDir, rigLog), "utf8");
  check(
    !/tree-sitter|grammar|\.wasm|highlights\.scm|parser\.worker/i.test(text),
    `no grammar or tree-sitter error in ${rigLog}`,
  );
  check(
    text.includes("colour truecolor") && !text.includes("colour 256"),
    "the binary ignored the folder's .env (RIG_COLOR=256 not applied)",
  );
  check(!existsSync(join(work, "bunfig-ran")), "the binary ignored the folder's bunfig.toml");
}

/** The bundled plugin the run unpacked: `<home>/bundled/<12 hex>/` holds the /do skill and its marker. */
function bundledSkills(): void {
  const root = join(home, "bundled");
  const dir = list(root).find((name) => /^[0-9a-f]{12}$/.test(name));
  check(
    dir !== undefined &&
      existsSync(join(root, dir, "skills", "do", "SKILL.md")) &&
      existsSync(join(root, dir, ".complete")),
    "bundled skills unpacked (bundled/<hash>/skills/do/SKILL.md and .complete)",
  );
}

/** Claude Code's project folders for the temp work dir: ~/.claude/projects/<its path, dashed>. */
function claudeProjects(): string[] {
  return claudeProjectDirs(projectsBefore, list(projectsDir), tmp).map((name) =>
    join(projectsDir, name),
  );
}

/** Every transcript line Claude Code wrote for the temp work dir. */
function transcript(): string {
  return claudeProjects()
    .flatMap((dir) =>
      readdirSync(dir)
        .filter((n) => n.endsWith(".jsonl"))
        .map((n) => readFileSync(join(dir, n), "utf8")),
    )
    .join("\n");
}

function cleanup(): void {
  for (const name of newRunLogs(logsBefore, list(logsDir), pids)) {
    console.log(`    removing ${join(logsDir, name)}`);
    rmSync(join(logsDir, name), { force: true });
  }
  for (const dir of claudeProjects()) {
    console.log(`    removing ${dir}`);
    rmSync(dir, { recursive: true, force: true });
  }
  rmSync(tmp, { recursive: true, force: true });
}

const alive = (pid: number) => leftovers().includes(pid);

/**
 * After a failure: SIGTERM to the Rig child first so its own shutdown stops the adapters and the
 * observer, a bounded wait, then SIGKILL to the tracked pids still running their recorded command.
 * Returns the pids that survive even that.
 */
async function stopEverything(): Promise<number[]> {
  if (pids[0] !== undefined) track(pids[0]);
  // The Rig child of the supervisor, or the one recorded earlier if the supervisor is gone.
  const rig = processes().find((r) => r.ppid === pids[0] && r.command === binary)?.pid ?? pids[1];
  // Found here before it was recorded: its log is this run's too, so cleanup must know the pid.
  if (rig !== undefined && !pids.includes(rig)) pids.push(rig);
  if (rig !== undefined && alive(rig)) {
    console.error(`    SIGTERM to Rig (pid ${rig})`);
    try {
      process.kill(rig, "SIGTERM");
    } catch {}
    const end = Date.now() + 10_000;
    while (leftovers().length > 0 && Date.now() < end) await Bun.sleep(200);
  }
  for (const pid of leftovers()) {
    console.error(`    SIGKILL to pid ${pid} (${seen.get(pid)})`);
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
  await Bun.sleep(1000);
  return leftovers();
}

let failed = false;
try {
  signature();
  await grammarProbe();
  initLocal();
  plantProjectConfig();
  plantHome();
  await tui();
  bundledSkills();
  readLogs();
} catch (error) {
  failed = true;
  console.error(`FAIL ${error instanceof Error ? error.message : error}`);
} finally {
  if (leftovers().length > 0) {
    failed = true;
    const survivors = await stopEverything();
    if (survivors.length > 0) {
      console.error(`FAIL still running after SIGKILL: ${survivors.join(", ")}`);
    }
  }
  cleanup();
}
console.log(failed ? "smoke: FAILED" : "smoke: passed");
process.exit(failed ? 1 : 0);
