/**
 * Rig's own slash commands: run by Rig, never sent to the agent. To add one, add an entry here; the
 * completion list and the input's colouring read this list too.
 */
import type { CommandMatch } from "../state/commands.ts";
import type { CommandInfo } from "../state/events.ts";
import type { CommandSet } from "./model/prompt.ts";
import type { Shell } from "./shell.ts";
import { modelWindow, modeWindow } from "./windows/choices.tsx";
import { requestClose, requestReload } from "./windows/confirm.tsx";
import { handoffWindow } from "./windows/handoff.tsx";
import { openHousekeeping } from "./windows/housekeeping.tsx";
import { localModelWindow } from "./windows/local-model.tsx";
import { openNotes } from "./windows/notes.tsx";
import { redactWindow } from "./windows/redact.tsx";
import { runsWindow } from "./windows/runs.tsx";
import { openUpdate } from "./windows/update.tsx";

interface RigCommand {
  name: string;
  description: string;
  run(shell: Shell): void;
}

/** In the order the completion list shows them. */
const COMMANDS: RigCommand[] = [
  {
    // The adapter doesn't support `/clear`.
    name: "clear",
    description: "Fresh session in this tab; the old one stays resumable",
    run: (shell) => shell.actions.clear(),
  },
  {
    name: "resume",
    description: "Restore an earlier run or tab",
    run: (shell) => shell.docked.open(runsWindow(shell)),
  },
  {
    name: "handoff",
    description: "Draft a starter prompt and continue in a fresh session",
    run: (shell) => shell.docked.open(handoffWindow(shell)),
  },
  {
    name: "notes",
    description: "Edit this project's notes (where things stand)",
    run: openNotes,
  },
  {
    name: "housekeeping",
    description: "Review memories proposed from finished sessions",
    run: openHousekeeping,
  },
  {
    name: "local",
    description: "New tab on a local model",
    run: (shell) => shell.docked.open(localModelWindow(shell, "open")),
  },
  {
    name: "model",
    description: "Switch model and effort",
    run: (shell) => shell.docked.open(modelWindow(shell)),
  },
  {
    name: "mode",
    description: "Switch permission mode",
    run: (shell) => shell.docked.open(modeWindow(shell)),
  },
  {
    name: "redact",
    description: "Hide paths, names and secrets on screen",
    run: (shell) => shell.docked.open(redactWindow(shell)),
  },
  { name: "close", description: "Close this tab", run: requestClose },
  {
    name: "reload",
    description: "Restart Rig with the same tabs (picks up code changes)",
    run: requestReload,
  },
  {
    name: "update",
    description: "Get the newest Rig and restart into it with the same tabs",
    run: openUpdate,
  },
  { name: "quit", description: "Quit Rig", run: (shell) => shell.actions.quit() },
];

export const RIG_COMMANDS: CommandInfo[] = COMMANDS.map(({ name, description }) => ({
  name,
  description,
}));

/** Claude Code's names for Rig commands; the adapter can't run them. */
const ALIASES: Record<string, string> = { exit: "quit" };

/** The command's name when the text is one of Rig's, typed alone. */
export function isRigCommand(text: string): string | undefined {
  const typed = /^\/(\S+)\s*$/.exec(text.trim())?.[1];
  const name = typed === undefined ? undefined : (ALIASES[typed] ?? typed);
  return name !== undefined && COMMANDS.some((c) => c.name === name) ? name : undefined;
}

/** Rig's commands and the agent's that match: exact first, then prefixes, then substrings. */
export function matchCommands(query: string, agent: readonly CommandInfo[]): CommandMatch[] {
  const all: CommandMatch[] = [
    ...RIG_COMMANDS.map((c) => ({ ...c, source: "rig" as const })),
    ...agent
      .filter((c) => !RIG_COMMANDS.some((r) => r.name === c.name))
      .map((c) => ({ ...c, source: "agent" as const })),
  ];
  if (query === "") return all;
  const q = query.toLowerCase();
  const exact = all.filter((c) => c.name.toLowerCase() === q);
  const prefix = all.filter(
    (c) => c.name.toLowerCase().startsWith(q) && c.name.toLowerCase() !== q,
  );
  const inner = all.filter(
    (c) => !c.name.toLowerCase().startsWith(q) && c.name.toLowerCase().includes(q),
  );
  return [...exact, ...prefix, ...inner];
}

/** The commands as the input uses them. `shell` is read when a command runs. */
export function commandSet(shell: () => Shell, agent: () => readonly CommandInfo[]): CommandSet {
  return {
    names: [...COMMANDS.map((c) => c.name), ...Object.keys(ALIASES)],
    match: (query) => matchCommands(query, agent()),
    find: isRigCommand,
    run: (name) => COMMANDS.find((c) => c.name === name)?.run(shell()),
  };
}
