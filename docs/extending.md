# Adding to Rig

Rig has no run-time plugins. You add a feature in the repo: usually one new file and one line in a list. Read [How Rig is built](architecture.md) first.

Use `bun run demo` to see your change. It plays scripted scenes, so it needs no Claude account and costs nothing. `scripts/demo.ts` has the scenes; add to one if yours needs something new.

- [A command](#a-command)
- [A window](#a-window)
- [A shortcut](#a-shortcut)
- [A panel section](#a-panel-section)
- [A risk rule](#a-risk-rule)
- [An event and its transcript row](#an-event-and-its-transcript-row)
- [A config key](#a-config-key)

## A command

Add an entry to `COMMANDS` in `src/ui/commands.ts`. The completion list and the input's colouring read the same list.

```ts
{
  name: "cancel",
  description: "Stop the current turn",
  run: (shell) => shell.actions.cancel(),
},
```

`run` gets the `Shell` (`src/ui/shell.ts`). If you need something Rig can't do yet, add it to `RigActions` in `src/ui/actions.ts` and implement it in `src/app/actions.ts`.

**Test:** `test/unit/state/commands.test.ts` for matching, and an app test (below) for what it does. **Docs:** the commands in [the guide](guide.md#keys).

## A window

A window docks above the input. Make one file in `src/ui/windows/` with a function that returns a `RigWindow`:

```tsx
/** /tabs: how many tabs are open. */
import type { RigWindow } from "../model/docked.ts";
import type { Shell } from "../shell.ts";
import { useTheme } from "../theme/theme-context.ts";
import { Docked, hints } from "./docked-window.tsx";

function Body(props: { shell: Shell }) {
  const t = useTheme();
  return <text fg={t.fg}>{`${props.shell.active.tabs.tabs().tabs.length} open`}</text>;
}

export function tabsWindow(shell: Shell): RigWindow {
  return {
    kind: "tabs",
    onKey(key) {
      if (key.name === "return") shell.docked.close();
    },
    view: () => (
      <Docked shell={shell} title="tabs" footer={hints(shell, "enter close")}>
        <Body shell={shell} />
      </Docked>
    ),
  };
}
```

Open it from a command or a shortcut with `shell.docked.open(tabsWindow(shell))`. Opening it again starts it fresh; if it holds unsaved text, do what `openNotes` in `src/ui/windows/notes.tsx` does. Esc closes it unless you give it an `onEscape`. For a list the user picks from, start from `src/ui/windows/sessions.tsx`; for a text area, `src/ui/windows/notes.tsx`.

**Test:** mount the app and press the keys.

```ts
import { expect, test } from "bun:test";
import { mountApp } from "../../../support/ui.tsx";

test("/tabs shows how many tabs are open", async () => {
  const { setup, frameWhere } = await mountApp();
  await setup.mockInput.typeText("/tabs");
  setup.mockInput.pressEnter();
  expect(await frameWhere((f) => f.includes("enter close"))).toContain("1 open");
  setup.renderer.destroy();
});
```

## A shortcut

Add an entry to `SHORTCUTS` in `src/ui/keys.ts`:

```ts
{
  on: (key) => key.meta && key.name === "t", // Alt+T
  when: (k) => !typingInWindow(k),
  run: ({ shell }) => shell.docked.open(tabsWindow(shell)),
},
```

The first entry that matches takes the key, so place matters. Check that terminals and tmux don't take the key first. The comments in the list name some that do.

**Docs:** the table in [the guide](guide.md#keys).

## A panel section

1. Add its id to `SECTION_IDS` in `src/persist/layout.ts`. The place in the list is the place on screen.
2. Make `src/ui/panel/sections/<id>.tsx`, exporting a `PanelSection`. `src/ui/panel/section.ts` explains each field.
3. Add it to `SECTIONS` in `src/ui/panel/sections/index.ts`. The type check fails until you do.

```tsx
/** MODEL: how full the context is. */
import { useTheme } from "../../theme/theme-context.ts";
import type { PanelSection, SectionProps } from "../section.ts";

function Body(props: SectionProps) {
  const t = useTheme();
  return <text fg={t.fg}>{`${props.panel.context.used ?? 0} tokens`}</text>;
}

export const modelSection: PanelSection = {
  name: "model",
  owner: "claude",
  empty: "no reading yet",
  quiet: (panel) => panel.context.used === undefined,
  keys: () => undefined,
  Body,
};
```

If it needs data the panel doesn't have, add the field to `PanelProps` (`src/ui/panel/props.ts`) and fill it in `src/ui/model/panel-data.ts`.

**Test:** `test/unit/ui/panel/panel-sections.test.tsx`. Tests there and in `test/unit/ui/panel/panel-nav.test.ts` list the sections in order and walk the cursor through them, so update those too.

## A risk rule

Risk flags inform the user. They never block anything.

- **A new command under an existing rule**, such as another way to delete files: change `simpleRule` in `src/detectors/risk.ts`.
- **A new rule:** add it to `RiskRule`, raise it in `reduceRisk`, then add its row to `RULEBOOK` and `ruleName` in `src/ui/panel/rulebook.ts`.

**Test:** `test/unit/detectors/risk.test.ts`. Add commands that must match and similar ones that must not, such as the same text inside quotes.

## An event and its transcript row

1. Add the variant to `RigEventBody` in `src/state/events.ts`.
2. Append it. If it comes from the adapter, translate it in `src/acp/`. If Rig makes it, call `log.append(...)` where it happens.
3. Handle it in the reducer that keeps the state you need. For a new reducer, add it to `src/ui/session-view.ts` beside the others.
4. To show it in the transcript, add a kind to `TranscriptItem` in `src/state/transcript.ts`, push it in `reduceItems`, and add its component to `ROWS` in `src/ui/transcript/rows/index.ts`. The type check fails until every kind has one.
5. If a resumed session must still have it, and the adapter doesn't replay it, save it: `STORED` in `src/persist/rig-log.ts`.

**Test:** feed events to the reducer with `stamp()` from `test/support/events.ts`.

## A config key

1. Add it to `RigConfig` and `DEFAULT_CONFIG` in `src/persist/config.ts`.
2. Add a `FIELDS` entry: its `zod` schema, the rule in words, the default as text, and `set`.
3. Read it where it is used. Pass the value in; don't load the config again.

A bad value must fall back to the default with a warning, which the entry gives you.

**Test:** `test/unit/persist/config.test.ts`. **Docs:** the defaults in [the guide](guide.md#config).

## Before you open the pull request

- Show session text, paths and names through `useDisplay()`, so redacted mode can mask them.
- Run `bun run check`, and `bun run test:e2e` if the screen changed.
- Keep source files under 600 lines. A test checks it.
