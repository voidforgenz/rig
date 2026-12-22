import { presentAgentCommands } from "./commands.ts";
import type { CommandInfo, ConfigOption, RigEvent } from "./events.ts";

/** What the header and input footer show for a tab's main session. */
export interface SessionInfoState {
  sessionId: string;
  modeId?: string;
  configOptions: ConfigOption[];
  title?: string;
  /** From `available_commands_update`, for slash autocomplete. */
  commands: CommandInfo[];
  /** From the user's prompt until every open prompt has ended or failed. */
  busy: boolean;
}

export function initialSessionInfo(sessionId: string): SessionInfoState {
  return { sessionId, configOptions: [], commands: [], busy: false };
}

export function reduceSessionInfo(state: SessionInfoState, event: RigEvent): SessionInfoState {
  if (!("sessionId" in event) || event.sessionId !== state.sessionId) return state;
  switch (event.type) {
    case "session_ready": {
      const next = { ...state, configOptions: event.configOptions };
      return event.modeId === undefined ? next : { ...next, modeId: event.modeId };
    }
    case "config_options":
      return { ...state, configOptions: event.configOptions };
    case "mode":
      return { ...state, modeId: event.modeId };
    case "commands":
      return { ...state, commands: presentAgentCommands(event.commands) };
    case "session_info":
      return event.title === undefined ? state : { ...state, title: event.title };
    case "user_prompt":
      return state.busy ? state : { ...state, busy: true };
    case "failure":
      return state.busy && !event.turnGoesOn ? { ...state, busy: false } : state;
    case "turn_end":
    case "session_reset":
      return state.busy ? { ...state, busy: false } : state;
    default:
      return state;
  }
}

/**
 * The effort beside the model in the input footer: the current value in lowercase (`xhigh` reads
 * better than the adapter's `Xhigh`), or nothing when there is no effort option or it is `default`.
 */
export function effortLabel(options: readonly ConfigOption[]): string | undefined {
  const value = options.find((o) => o.id === "effort")?.currentValue;
  return value === undefined || value === "default" ? undefined : value.toLowerCase();
}

/** Display name of a config option's current value, e.g. the model. */
export function currentChoiceName(
  options: readonly ConfigOption[],
  id: string,
): string | undefined {
  const option = options.find((o) => o.id === id);
  if (!option) return undefined;
  return option.options.find((c) => c.value === option.currentValue)?.name ?? option.currentValue;
}
