import type { JSX } from "solid-js";
import { MARK } from "./spacing.ts";

/** Body content with no marker slot of its own: it starts at `TEXT`, past the slot. */
export function Indent(props: { children: JSX.Element }) {
  return (
    <box flexDirection="column" paddingLeft={MARK}>
      {props.children}
    </box>
  );
}
