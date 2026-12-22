/** Redacted mode: what is masked, saved on every change, and the names to mask. */
import { type Accessor, createEffect, createSignal, on } from "solid-js";
import { type Dictionary, PRESETS, type RedactState } from "../../privacy/redact.ts";
import { extendDictionary, toolPathsOf } from "../../state/redact-dictionary.ts";
import type { TranscriptState } from "../../state/transcript.ts";

/** Saved state, the names to mask (built at boot) and where to persist changes. */
export interface RedactSettings {
  initial: RedactState;
  recovered: boolean;
  dictionary: Dictionary;
  save(state: RedactState): void;
}

export interface Redaction {
  state: Accessor<RedactState>;
  dictionary: Accessor<Dictionary>;
  /** Adds names to mask. */
  learn(additions: Parameters<typeof extendDictionary>[1]): void;
  /** Ctrl+X Ctrl+R: on or off, keeping the switches; with none saved, Default's. */
  flip(): void;
  /** Saves the picker's draft, when it changes anything. */
  apply(draft: RedactState): void;
}

export function createRedaction(
  saved: RedactSettings,
  from: {
    branch(): string | undefined;
    sessionIds(): string[];
    /** Every transcript on the active tab, subagents' included. */
    transcripts(): TranscriptState[];
    notice(message: string): void;
  },
): Redaction {
  const [state, setState] = createSignal<RedactState>(saved.initial);
  createEffect(on(state, (now) => saved.save(now), { defer: true }));
  const [dictionary, setDictionary] = createSignal<Dictionary>(saved.dictionary);
  const learn: Redaction["learn"] = (additions) =>
    void setDictionary((dict) => extendDictionary(dict, additions));
  createEffect(() => {
    const branch = from.branch();
    if (branch) learn({ branches: [branch] });
  });
  createEffect(() => learn({ sessionIds: from.sessionIds() }));
  /** Tool paths already learned, so a streamed chunk rescans nothing new. */
  const learnedPaths = new Set<string>();
  createEffect(() => {
    const fresh: string[] = [];
    for (const item of from.transcripts().flatMap((tr) => tr.items)) {
      for (const path of toolPathsOf(item)) {
        if (learnedPaths.has(path)) continue;
        learnedPaths.add(path);
        fresh.push(path);
      }
    }
    if (fresh.length > 0) learn({ toolPaths: fresh });
  });
  if (saved.recovered) {
    from.notice("Redacted mode's saved state couldn't be read, so it is on with Default.");
  }

  return {
    state,
    dictionary,
    learn,
    flip: () =>
      void setState((s) =>
        s.on
          ? { on: false, switches: s.switches }
          : { on: true, switches: s.switches.length > 0 ? s.switches : [...PRESETS.default] },
      ),
    apply(draft) {
      const now = state();
      const unchanged =
        now.on === draft.on &&
        now.switches.length === draft.switches.length &&
        now.switches.every((s, i) => s === draft.switches[i]);
      if (!unchanged) setState(draft);
    },
  };
}
