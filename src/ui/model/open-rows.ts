import { type Accessor, createSignal } from "solid-js";
import { toggled } from "../transcript/row-ids.ts";

export type OpenRows = ReturnType<typeof createOpenRows>;

const NONE: ReadonlySet<string> = new Set();

/** Per tab: the tool groups, tool calls and thoughts the user opened with a click. */
export function createOpenRows(tabId: Accessor<string>) {
  const [byTab, setByTab] = createSignal<Record<string, ReadonlySet<string>>>({});
  const all = () => byTab()[tabId()] ?? NONE;
  return {
    all,
    isOpen: (key: string) => all().has(key),
    toggle(key: string) {
      const id = tabId();
      setByTab((tabs) => ({ ...tabs, [id]: toggled(tabs[id] ?? NONE, key) }));
    },
  };
}
