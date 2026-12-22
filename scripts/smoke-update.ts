#!/usr/bin/env bun
/**
 * Proves on this machine that a built Rig updates itself: `bun run smoke:update`. It compiles three
 * versions with a throwaway key and a local address in them, serves them, and checks that
 *
 * 1. the first finds, downloads and is replaced by the second at its next start,
 * 2. the third, which never starts, is undone and not tried again,
 * 3. nothing is left beside the app.
 *
 * On a Mac and Linux the first two are the real Rig in a pseudo-terminal. Windows has none here, so
 * the real Rig only does the replacing, and smoke-update-app.ts stands in for the rest. `--no-screen`
 * takes that way on any system.
 *
 * Everything is made in a temp folder: no release build can hold this key or address
 * (`RIG_UPDATE_TEST` in build-lib.ts).
 */
import { generateKeyPairSync, sign } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tarCommand } from "../src/update/fetch.ts";
import { appName, readRecord } from "../src/update/folder.ts";
import { hashFile } from "../src/update/hash.ts";
import { LIST_FILE, SIGNATURE_FILE } from "../src/update/list.ts";
import { buildConfig, TARGETS, withoutBunLeftovers } from "./build-lib.ts";
import { downloadOf, updateListText } from "./package-lib.ts";
import { openRig, READY, START_MS, smokeEnv } from "./smoke-app-lib.ts";

const root = join(import.meta.dir, "..");
const windows = process.platform === "win32";
const screenless = windows || process.argv.includes("--no-screen");
const [OLD, NEW, BROKEN] = ["9.0.1", "9.0.2", "9.0.3"] as const;
const target = TARGETS.find((t) => t.os === process.platform && t.cpu === process.arch);
if (!target) throw new Error(`No build for ${process.platform}-${process.arch}.`);
const { archive, inside } = downloadOf(target);
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "rig-smoke-update-")));
const claude = join(tmp, "bin", screenless ? "claude-app.exe" : "claude");
const env = { ...smokeEnv(tmp), CLAUDE_CODE_EXECUTABLE: claude };
const home = join(tmp, "rig");
mkdirSync(home);

function check(ok: boolean, label: string, detail: unknown = ""): void {
  if (!ok) throw new Error(`FAILED ${label}\n${detail}`);
  console.log(`ok  ${label}`);
}

const key = generateKeyPairSync("ed25519");
const publicKey = key.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const served = join(tmp, "served");
mkdirSync(served);
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const file = Bun.file(join(served, new URL(request.url).pathname));
    return (await file.exists()) ? new Response(file) : new Response("", { status: 404 });
  },
});
const url = `http://127.0.0.1:${server.port}`;

/** One version of the real Rig, or of the stand-in. */
async function build(version: string, kind: "rig" | "stand-in" | "broken"): Promise<string> {
  const outfile = join(tmp, `built-${version}-${kind}${windows ? ".exe" : ""}`);
  if (!target) throw new Error("no target");
  const config = buildConfig(target, root, {
    outfile,
    ...(kind === "rig" ? {} : { entry: join(import.meta.dir, "smoke-update-app.ts") }),
  });
  const packageJson: Bun.BunPlugin = {
    name: "rig-smoke-version",
    setup(b) {
      b.onLoad({ filter: /[\\/]package\.json$/ }, ({ path }) => {
        const text = readFileSync(path, "utf8");
        const own = path === join(root, "package.json");
        const contents = own ? JSON.stringify({ ...JSON.parse(text), version }) : text;
        return { contents, loader: "json" };
      });
    },
  };
  const result = await Bun.build({
    ...config,
    plugins: [packageJson, ...(config.plugins ?? [])],
    define: {
      ...config.define,
      RIG_UPDATE_TEST: JSON.stringify({ url, key: publicKey }),
      RIG_SMOKE_BROKEN: String(kind === "broken"),
    },
  });
  if (!result.success) throw new Error(result.logs.join("\n"));
  return outfile;
}

/** Puts a version on the server as the newest release. */
async function publish(version: string, app: string): Promise<void> {
  const folder = archive.replace(/\.(zip|tar\.gz)$/, "");
  const work = join(tmp, `pack-${version}`);
  mkdirSync(join(work, folder), { recursive: true });
  mkdirSync(join(served, version));
  copyFileSync(app, join(work, folder, inside));
  const to = join(served, version, archive);
  // Windows' tar picks the format from the name.
  const cmd = archive.endsWith(".tar.gz")
    ? ["tar", "-czf", to, folder]
    : windows
      ? [tarCommand("win32"), "-a", "-cf", to, folder]
      : ["zip", "-q", "-r", "-X", to, folder];
  const out = Bun.spawnSync(cmd, { cwd: work, stdin: "ignore" });
  if (out.exitCode !== 0) throw new Error(`${cmd[0]}: ${out.stderr}`);
  if (!target) throw new Error("no target");
  const { size } = statSync(to);
  const files = { archive, sha256: await hashFile(to), size, app: await hashFile(app) };
  const text = updateListText(version, [{ target, ...files }]);
  writeFileSync(join(served, LIST_FILE), text);
  const signature = sign(null, Buffer.from(text), key.privateKey).toString("base64");
  writeFileSync(join(served, SIGNATURE_FILE), signature);
}

const exe = join(tmp, "app", appName(process.platform));
const versionOf = (app: string) =>
  Bun.spawnSync([app, "--version"], { env, stdin: "ignore", timeout: START_MS })
    .stdout.toString()
    .trim();
const isVersion = (version: string, label: string) => {
  const now = versionOf(exe);
  check(now.startsWith(`rig ${version}`), `${label}: ${now}`);
};
const downloaded = async (version: string): Promise<boolean> => {
  const end = Date.now() + 20_000;
  const done = join(home, "updates", version, "done.json");
  while (!existsSync(done) && Date.now() < end) await Bun.sleep(50);
  return existsSync(done);
};
const isClean = () => {
  const names = readdirSync(join(tmp, "app"));
  check(names.length === 1, "nothing is left beside the app", names.join(", "));
};

async function withScreen(): Promise<void> {
  const open = () => openRig(exe, env, join(tmp, "work"));
  const quits = async (rig: ReturnType<typeof open>) => {
    const code = await rig.quit();
    check(code === 0, `it quits (${code})`, rig.shown());
  };
  let rig = open();
  try {
    check(await rig.shows(READY), `Rig ${OLD} starts`, rig.shown());
    check(await downloaded(NEW), `it downloads ${NEW} by itself`);
    check(await rig.shows("is ready"), "it says so", rig.shown());
    isVersion(OLD, "the app is still the old one");
    await quits(rig);

    rig = open();
    check(await rig.shows(`Updated to Rig ${NEW}`), `the next start is ${NEW}`, rig.shown());
    isVersion(NEW, "the app was replaced");
    check(!readRecord(home).trial, "its trial is over");
    await quits(rig);
    isClean();

    await publish(BROKEN, broken);
    rig = open();
    check(await rig.shows(READY), "Rig starts again");
    rig.type("/update");
    await Bun.sleep(300);
    rig.type("\r");
    check(await rig.shows("start here"), `${BROKEN} is undone in place`, rig.shown());
    isVersion(NEW, "the app is the one before it");
    await quits(rig);
  } finally {
    rig.kill();
  }
}

/** Not spawnSync: that would stop the server in this process from answering the app. */
async function runToEnd(app: string): Promise<{ code: number; stderr: string }> {
  const proc = Bun.spawn([app], {
    env,
    cwd: join(tmp, "work"),
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
    timeout: START_MS,
  });
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  return { code, stderr };
}

/** Rig asks Claude Code for its version first, and smokeEnv's shell script can't run on Windows. */
async function buildClaude(): Promise<void> {
  const entry = join(tmp, "claude.ts");
  writeFileSync(entry, 'console.log("99.0.0 (Claude Code)");\n');
  const result = await Bun.build({ entrypoints: [entry], compile: { outfile: claude } });
  if (!result.success) throw new Error(result.logs.join("\n"));
}

async function withoutScreen(standIn: string): Promise<void> {
  const logFile = join(home, "smoke.log");
  /** Runs the app to its end; what the stand-in logged. */
  const run = async (app: string) => {
    rmSync(logFile, { force: true });
    const { code, stderr } = await runToEnd(app);
    const log = existsSync(logFile) ? readFileSync(logFile, "utf8") : "";
    return { log, all: `exit ${code}\n${log}\n${stderr}` };
  };
  const first = await run(standIn);
  check(
    first.log.includes('"phase":"ready"'),
    `${NEW} is found, downloaded and checked`,
    first.all,
  );
  check(first.log.includes(", 0 others"), "it doesn't count itself as another Rig", first.all);
  isVersion(OLD, "the app is still the old one");
  const second = await run(exe);
  check(
    second.log.includes(`${NEW} started: Updated to Rig ${NEW}`),
    `the real Rig ${OLD} replaces itself and starts ${NEW}`,
    second.all,
  );
  isVersion(NEW, "the app was replaced");
  await publish(BROKEN, broken);
  const third = await run(exe);
  check(third.log.includes('"phase":"ready"'), `${BROKEN} is downloaded`, third.all);
  const fourth = await run(exe);
  check(
    fourth.log.includes(`${BROKEN} broke`) &&
      fourth.log.includes(`${NEW} started: Rig ${BROKEN} didn't`),
    `${BROKEN} is undone and ${NEW} starts`,
    fourth.all,
  );
  isVersion(NEW, "the app is the one before it");
}

let broken = "";
try {
  await withoutBunLeftovers(process.cwd(), async () => {
    const old = await build(OLD, "rig");
    const next = await build(NEW, screenless ? "stand-in" : "rig");
    broken = await build(BROKEN, "broken");
    mkdirSync(join(tmp, "app"));
    copyFileSync(old, exe);
    await publish(NEW, next);
    if (screenless) {
      await buildClaude();
      await withoutScreen(await build(OLD, "stand-in"));
    } else await withScreen();
  });
  check(readRecord(home).bad.join() === BROKEN, `${BROKEN} won't be tried again`);
  const last = screenless ? undefined : openRig(exe, env, join(tmp, "work"));
  if (last) {
    check(await last.shows(READY), "Rig still starts");
    await Bun.sleep(1000);
    await last.quit();
  } else {
    await runToEnd(exe);
  }
  check(!existsSync(join(home, "updates", BROKEN)), "and isn't downloaded again");
  isVersion(NEW, "the app");
  isClean();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  server.stop(true);
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
