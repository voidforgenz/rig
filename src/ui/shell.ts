/**
 * What a window or a command can use. Each gets this one object, so adding either never means
 * editing `App()`.
 */
import type { ImageRenderProtocol } from "@opentui/core";
import type { Accessor } from "solid-js";
import type { ProjectConfig } from "../persist/config.ts";
import type { Notes } from "../state/notes.ts";
import type { Housekeeping, PluginOffer, RigActions, Updates } from "./actions.ts";
import type { ActiveSession } from "./model/active-session.ts";
import type { Attachments } from "./model/attachments.ts";
import type { Docked } from "./model/docked.ts";
import type { Redaction } from "./model/redaction.ts";

export interface Shell {
  actions: RigActions;
  active: ActiveSession;
  /** Opens, focuses and closes windows. */
  docked: Docked;
  /** Wall-clock ms, moving while something on screen needs it. */
  clock: Accessor<number>;
  /** Rows a window's scrolling part may take. */
  bodyRows(): number;
  /** The input holds no text, so a window may take the keys. */
  inputEmpty(): boolean;
  redaction: Redaction;
  attachments: Pick<Attachments, "pending" | "remove">;
  notes(): Notes;
  /** The project's own `.rig/config.toml`, as boot read it. */
  projectConfig: ProjectConfig | undefined;
  pluginOffer(): PluginOffer | undefined;
  /** None without Claude Code to ask. */
  housekeeping: Housekeeping | undefined;
  /** None when Rig runs from source. */
  updates: Updates | undefined;
  imageProtocol: ImageRenderProtocol;
}
