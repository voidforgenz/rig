/**
 * Rig's own health before the first prompt: six checks the HEALTH section shows
 * until a turn gives it session metrics. Pure over what the app already knows.
 */

import type { RunnerState } from "../runner/runner.ts";
import type { Notes } from "../state/notes.ts";
import type { Limits } from "../state/usage.ts";
import { ago } from "../text/format.ts";

export type CheckStatus = "ok" | "warn" | "fail" | "pending";

export interface BootCheck {
  id: "claude" | "account" | "config" | "git" | "observer" | "notes";
  status: CheckStatus;
  detail: string;
}

export interface BootInput {
  /** The active tab's session: `model` once ready, `failure` when it could not start. */
  session: { status: "starting" | "ready" | "failed"; model?: string; failure?: string };
  /** Undefined until the account's limits have been asked for and answered. */
  limits: Limits | undefined;
  /** Warnings from reading config.toml. */
  configWarnings: number;
  /** The project has a `.rig/config.toml` that Rig ignores until it is trusted. */
  projectConfigUntrusted?: boolean;
  /** The branch; undefined outside a repository. */
  branch: string | undefined;
  /** The model server; undefined when the observer is off. */
  runner: RunnerState | undefined;
  notes: Notes;
  now: number;
}

function claude(session: BootInput["session"]): BootCheck {
  if (session.status === "failed")
    return { id: "claude", status: "fail", detail: session.failure ?? "could not start" };
  return session.status === "ready"
    ? { id: "claude", status: "ok", detail: session.model ?? "ready" }
    : { id: "claude", status: "pending", detail: "starting" };
}

function observer(runner: RunnerState | undefined): BootCheck {
  if (runner === undefined) return { id: "observer", status: "ok", detail: "off" };
  switch (runner.phase) {
    case "ready":
      return { id: "observer", status: "ok", detail: "model server ready" };
    case "stopped":
      return { id: "observer", status: "fail", detail: `stopped: ${runner.reason}` };
    case "downloading":
      return {
        id: "observer",
        status: "pending",
        detail: `downloading ${runner.what} ${runner.percent}%`,
      };
    default:
      return { id: "observer", status: "pending", detail: "starting" };
  }
}

/** Always the six checks, in the order the section lists them. */
export function bootChecks(input: BootInput): BootCheck[] {
  const { limits, configWarnings: warnings, notes } = input;
  return [
    claude(input.session),
    limits === undefined
      ? { id: "account", status: "pending", detail: "reading limits" }
      : {
          id: "account",
          status: "ok",
          detail: limits.available ? "plan limits read" : "api key, no plan limits",
        },
    input.projectConfigUntrusted
      ? { id: "config", status: "warn", detail: "project config not trusted" }
      : warnings === 0
        ? { id: "config", status: "ok", detail: "config.toml clean" }
        : {
            id: "config",
            status: "warn",
            detail: `${warnings} ${warnings === 1 ? "warning" : "warnings"} in config.toml`,
          },
    { id: "git", status: "ok", detail: input.branch ?? "not a git repo" },
    observer(input.runner),
    {
      id: "notes",
      status: "ok",
      detail:
        notes.editedAt === undefined
          ? "none yet · /notes"
          : `edited ${ago(new Date(notes.editedAt).toISOString(), input.now)}`,
    },
  ];
}
