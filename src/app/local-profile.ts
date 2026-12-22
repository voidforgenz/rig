/** Local-profile tabs: getting their model and its server ready, and the picker's list. */
import { existsSync } from "node:fs";
import type { Launch } from "../acp/client.ts";
import type { RigConfig } from "../persist/config.ts";
import { localConfigDir } from "../persist/init-local.ts";
import { displayNames } from "../runner/model-id.ts";
import type { Runner, RunnerState } from "../runner/runner.ts";
import type { LocalModels } from "../ui/actions.ts";
import type { LocalProfileOptions } from "./tabs/types.ts";

type LocalConfig = RigConfig["local"];

/** Each configured model's short name, by id. */
const namesOf = (models: LocalConfig["models"]) => displayNames(models.map((m) => m.id));

/**
 * Resolves once the runner is ready (nothing to report), or with why it stopped, or, when `signal`
 * fires, with nothing. While it isn't ready, `report` says so in the tab.
 */
function whenReady(
  runner: Runner,
  report: (text: string | undefined) => void,
  signal: AbortSignal,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    const finish = (problem?: string) => {
      off();
      signal.removeEventListener("abort", onAbort);
      resolve(problem);
    };
    const onAbort = () => finish();
    const check = (state: RunnerState) => {
      if (state.phase === "ready") finish();
      else if (state.phase === "stopped") finish(`The local model server stopped: ${state.reason}`);
      else report("waiting for the model server");
    };
    const off = runner.subscribe(check);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) return finish();
    check(runner.state());
  });
}

/** "downloading Qwen3.6-35B-A3B 34%"; no percent until the size is known. */
function downloadingText(name: string, p: { received: number; total?: number }): string {
  return p.total
    ? `downloading ${name} ${Math.min(100, Math.floor((p.received / p.total) * 100))}%`
    : `downloading ${name}`;
}

export function localProfile(opts: {
  home: string;
  runner: Runner;
  launch: (model: string, runner: Runner) => Launch;
  config: LocalConfig;
}): LocalProfileOptions {
  const { home, runner, config } = opts;
  const names = namesOf(config.models);
  return {
    // Lazy: the controller creates the launcher with the tab, before its preflight has
    // waited for the model; the server's address and key are read when the adapter starts.
    launch: (model) => (connect) => opts.launch(model, runner)(connect),
    // Claude Code would create the dir itself, silently, without the short rules. Then
    // this model's file (a download shows in the tab; the tab holds the prompt), then the
    // server: a model that is already there waits only for the server being up.
    preflight: async (model, report, signal) => {
      if (!existsSync(localConfigDir(home)))
        return "Local profile isn't set up. Run `rig init-local`, then press r.";
      const name = names.get(model) ?? model;
      try {
        await runner.ensureLocal(model, (p) => report(downloadingText(name, p)), signal);
      } catch (error) {
        if (signal.aborted) return undefined;
        return `Couldn't get ${name}: ${error instanceof Error ? error.message : error}`;
      }
      report(undefined);
      return whenReady(runner, report, signal);
    },
    models: config.models.map((m) => m.id),
    limits: config,
  };
}

/**
 * Rows at once; each one's downloaded state and size follow as the store answers (a size for a
 * model that isn't there yet comes from the network).
 */
export function listLocalModels(runner: Runner, models: LocalConfig["models"]): LocalModels {
  const names = namesOf(models);
  const rows = models.map((m) => ({
    name: m.id,
    label: names.get(m.id) ?? m.id,
  }));
  return {
    models: rows,
    preferred: rows[0]?.name ?? "",
    details: rows.map(async (row) => {
      try {
        const status = await runner.modelStatus(row.name);
        return {
          ...row,
          downloaded: status.downloaded,
          ...(status.size === undefined ? {} : { size: status.size }),
        };
      } catch {
        return row;
      }
    }),
  };
}
