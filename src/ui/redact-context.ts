import {
  type Accessor,
  createComponent,
  createContext,
  createMemo,
  type JSX,
  useContext,
} from "solid-js";
import {
  compilePolicy,
  type Dictionary,
  emptyDictionary,
  type Policy,
  PRESETS,
  type RedactState,
  redact,
  redactCommand,
  redactLines,
  redactMarkdown,
  redactPatch,
  type Switch,
} from "../privacy/redact.ts";
import { sanitize, toPlainText } from "../text/sanitize.ts";

/**
 * The one way on-screen text is shown in redacted mode or out of it. Each function sanitises,
 * then masks under the current policy; reading the policy inside makes every text expression that
 * calls one re-render when redacted mode toggles or the dictionary grows.
 */
export interface Display {
  show(text: string): string;
  lines(text: string): string;
  patch(text: string): string;
  markdown(text: string): string;
  command(text: string): string;
  active(): boolean;
  state(): RedactState;
  /** Redacted mode is on with this switch. */
  has(s: Switch): boolean;
}

const RedactContext = createContext<Display>();

const plain = (text: string) => toPlainText(sanitize(text));

function display(policy: Accessor<Policy>, state: Accessor<RedactState>): Display {
  return {
    show: (text) => redact(plain(text), policy()),
    lines: (text) => redactLines(plain(text), policy()),
    patch: (text) => redactPatch(plain(text), policy()),
    markdown: (text) => redactMarkdown(plain(text), policy()),
    command: (text) => redactCommand(plain(text), policy()),
    active: () => policy().active,
    state,
    has: (s) => {
      const st = state();
      return st.on && st.switches.includes(s);
    },
  };
}

const OFF_STATE: RedactState = { on: false, switches: [...PRESETS.default] };
const OFF_POLICY = compilePolicy(OFF_STATE, emptyDictionary());
/** Outside a provider (isolated component tests): sanitise only. */
const INACTIVE = display(
  () => OFF_POLICY,
  () => OFF_STATE,
);

export function RedactProvider(props: {
  state: Accessor<RedactState>;
  dictionary: Accessor<Dictionary>;
  children: JSX.Element;
}): JSX.Element {
  // Off, the dictionary isn't read and the one inactive policy comes back, so names learned while
  // off re-render nothing.
  const policy = createMemo(() => {
    const state = props.state();
    return state.on && state.switches.length > 0
      ? compilePolicy(state, props.dictionary())
      : OFF_POLICY;
  });
  const value = display(policy, () => props.state());
  return createComponent(RedactContext.Provider, {
    value,
    get children() {
      return props.children;
    },
  });
}

export function useDisplay(): Display {
  return useContext(RedactContext) ?? INACTIVE;
}
