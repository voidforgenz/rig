#!/usr/bin/env bun
/**
 * Checks that one built app starts on the machine it is for: `bun run smoke:app dist/<file>`. The
 * release workflow runs it on every platform, so it needs no account, model or Claude Code.
 *
 * 1. `--version` prints package.json's version.
 * 2. In adapter mode it answers ACP's `initialize`.
 * 3. Not on Windows: in a pseudo-terminal, with a stand-in `claude`, the first screen draws, and
 *    ctrl+c twice quits with exit 0.
 *
 * HOME and RIG_HOME are a temp folder, and a dead proxy keeps the Mac app from starting its model
 * download. smoke-binary.ts is the fuller test of the Mac app on a developer's own machine.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { VERSION } from "../src/platform/version.ts";
import { openRig, READY, START_MS, smokeEnv } from "./smoke-app-lib.ts";

const [file, ...extra] = process.argv.slice(2);
if (!file || extra.length > 0) {
  console.error("Usage: bun run smoke:app <built app>");
  process.exit(1);
}
const app = resolve(file);
const tmp = mkdtempSync(join(tmpdir(), "rig-smoke-app-"));

function check(ok: boolean, label: string, detail = ""): void {
  if (!ok) throw new Error(`FAILED ${label}${detail && `\n${detail}`}`);
  console.log(`ok  ${label}`);
}

function version(env: Record<string, string | undefined>): void {
  const out = Bun.spawnSync([app, "--version"], { env, stdin: "ignore", timeout: START_MS });
  const text = out.stdout.toString().trim();
  const right = text === `rig ${VERSION}` || text.startsWith(`rig ${VERSION} (`);
  check(out.exitCode === 0 && right, `--version: ${text}`, out.stderr.toString());
}

async function adapter(env: Record<string, string | undefined>): Promise<void> {
  const proc = Bun.spawn([app], {
    env: { ...env, RIG_ADAPTER: "1" },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
    timeout: START_MS,
  });
  const params = { protocolVersion: 1, clientCapabilities: {} };
  proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params })}\n`);
  await proc.stdin.flush();
  let text = "";
  for await (const chunk of proc.stdout.pipeThrough(new TextDecoderStream())) {
    text += chunk;
    if (text.includes("\n")) break;
  }
  proc.kill();
  await proc.exited;
  check(text.includes('"agentCapabilities"'), "the Claude adapter inside it answers", text);
}

async function screen(env: Record<string, string | undefined>): Promise<void> {
  const rig = openRig(app, env, join(tmp, "work"));
  try {
    check(await rig.shows(READY, START_MS), "the first screen draws", rig.shown());
    const code = await rig.quit();
    check(code === 0, `ctrl+c twice quits (${code})`);
  } finally {
    rig.kill();
  }
}

try {
  const env = smokeEnv(tmp);
  version(env);
  await adapter(env);
  if (process.platform === "win32") console.log("--  no screen check on Windows");
  else await screen(env);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
