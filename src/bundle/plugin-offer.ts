/**
 * The bundled /do calls skills from two third-party Claude Code plugins. At start Rig checks
 * `claude plugin list --json` and, when any are missing, asks once; yes installs them through
 * Claude Code's own CLI (user scope, so Claude Code keeps them updated), no is remembered in
 * `<rigHome>/plugin-offer.json`. Rig writes to the Claude config only through `claude`, and only
 * after a yes.
 */

import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ClaudeResult, ClaudeRun } from "../platform/run.ts";

export interface OfferedPlugin {
  /** `name@marketplace`, as `claude plugin list --json` lists it. */
  id: string;
  name: string;
  marketplace: string;
  /** What `claude plugin marketplace add` takes. */
  source: string;
}

export const OFFERED_PLUGINS: readonly OfferedPlugin[] = [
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
];

export function pluginOfferPath(home: string): string {
  return join(home, "plugin-offer.json");
}

/** Any file there means no: Rig never asks again. Atomic, like trust.json. */
export function declinePluginOffer(home: string, now: Date = new Date()): void {
  mkdirSync(home, { recursive: true });
  const path = pluginOfferPath(home);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ declined: true, at: now.toISOString() }, null, 2)}\n`);
  renameSync(temp, path);
}

const lastLine = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1);

/** Why a run failed, for a notice: its last stderr line, else its exit code. No final period. */
function reason(r: ClaudeResult): string {
  return (lastLine(r.stderr) ?? `exit code ${r.exitCode}`).replace(/\.+$/, "");
}

/** `--json` output that should be an array of objects; undefined when it isn't. */
function parseArray(stdout: string): Array<Record<string, unknown>> | undefined {
  try {
    const raw: unknown = JSON.parse(stdout);
    return Array.isArray(raw) ? raw.filter((x) => typeof x === "object" && x !== null) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The offered plugins not installed (listed at all, enabled or not, counts as installed). Empty
 * when the offer was declined, or when `plugin list` fails: that only goes to `log`.
 */
export async function pluginsToOffer(opts: {
  home: string;
  run: ClaudeRun;
  log?: (message: string) => void;
}): Promise<OfferedPlugin[]> {
  if (existsSync(pluginOfferPath(opts.home))) return [];
  let result: ClaudeResult;
  try {
    result = await opts.run(["plugin", "list", "--json"]);
  } catch (error) {
    opts.log?.(`plugin offer: claude plugin list failed: ${error}`);
    return [];
  }
  const plugins = result.exitCode === 0 ? parseArray(result.stdout) : undefined;
  if (!plugins) {
    opts.log?.(
      `plugin offer: claude plugin list failed (exit ${result.exitCode}): ${reason(result)}`,
    );
    return [];
  }
  const installed = new Set(plugins.map((p) => p.id).filter((id) => typeof id === "string"));
  return OFFERED_PLUGINS.filter((p) => !installed.has(p.id));
}

/** The offer window's text, naming the missing plugins. */
export function pluginOfferText(names: readonly string[]): string {
  return `/do works best with these Claude Code plugins: ${names.join(", ")}. Install them now? They go to your Claude Code config (user scope).`;
}

const attempt = async (run: ClaudeRun, args: string[]): Promise<ClaudeResult> => {
  try {
    return await run(args);
  } catch (error) {
    return { exitCode: 1, stdout: "", stderr: String(error) };
  }
};

/**
 * Adds each plugin's marketplace when Claude Code doesn't list it, then installs the plugin at user
 * scope, one after another. One notice for what installed, one per failure. No `-y`: a
 * marketplace-declared command must be confirmed by a person, so such an install fails here.
 */
export async function installPlugins(opts: {
  plugins: readonly OfferedPlugin[];
  run: ClaudeRun;
  log?: (message: string) => void;
}): Promise<string[]> {
  const { plugins, run, log } = opts;
  const failures: string[] = [];
  const installed: string[] = [];
  const fail = (p: OfferedPlugin, r: ClaudeResult) => {
    log?.(
      `plugin offer: ${p.id} failed (exit ${r.exitCode}): ${r.stderr.trim() || r.stdout.trim()}`,
    );
    failures.push(`Couldn't install ${p.name}: ${reason(r)}.`);
  };
  const listed = await attempt(run, ["plugin", "marketplace", "list", "--json"]);
  const markets = listed.exitCode === 0 ? parseArray(listed.stdout) : undefined;
  if (!markets) {
    for (const p of plugins) fail(p, listed);
    return failures;
  }
  const known = new Set(markets.map((m) => m.name).filter((n) => typeof n === "string"));
  for (const p of plugins) {
    if (!known.has(p.marketplace)) {
      const added = await attempt(run, ["plugin", "marketplace", "add", p.source]);
      if (added.exitCode !== 0) {
        fail(p, added);
        continue;
      }
      known.add(p.marketplace);
    }
    const result = await attempt(run, ["plugin", "install", p.id, "-s", "user", "--json"]);
    if (result.exitCode === 0) installed.push(p.name);
    else fail(p, result);
  }
  return [
    ...(installed.length > 0 ? [`Installed ${installed.join(", ")}. New sessions have them.`] : []),
    ...failures,
  ];
}

/** The real runner: `claude` at `path`, Rig's own environment (so CLAUDE_CONFIG_DIR holds). */
export function claudeRunner(path: string, env: Record<string, string | undefined>): ClaudeRun {
  return async (args) => {
    const proc = Bun.spawn([path, ...args], {
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: RUN_TIMEOUT_MS,
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { exitCode, stdout, stderr };
  };
}

/** A clone of a marketplace repo can take a while; a hung one should not run forever. */
const RUN_TIMEOUT_MS = 5 * 60_000;
