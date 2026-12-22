/** The frame every window the user opens shares, and its footer hints. */
import type { JSX } from "solid-js";
import type { Shell } from "../shell.ts";
import { DockWindow } from "./dock.tsx";

const UNFOCUSED = "tab to focus";

/** A footer of key hints, ending in how to get the keys back while the window lacks them. */
export function hints(shell: Shell, ...parts: string[]): string {
  return [...parts, shell.docked.focused() ? "" : UNFOCUSED].filter(Boolean).join(" · ");
}

export function Docked(props: {
  shell: Shell;
  title: string;
  /** Muted, after ` · `. */
  detail?: string;
  chip?: string;
  tint?: "warn" | "accent" | "ok";
  footer: string;
  children: JSX.Element;
}) {
  return (
    <DockWindow
      title={props.title}
      detail={props.detail}
      chip={props.chip ?? "›"}
      tint={props.tint ?? "accent"}
      position=""
      focused={props.shell.docked.focused()}
      onFocus={() => props.shell.docked.focus()}
      footer={props.footer}
    >
      {props.children}
    </DockWindow>
  );
}
