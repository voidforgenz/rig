/** /resume: earlier runs of this project, and the tabs inside one. */

import { batch, createSignal, For, Show } from "solid-js";
import type { RunSummary, TabSummary } from "../../persist/run-summaries.ts";
import { clip } from "../../text/format.ts";
import type { RigWindow } from "../model/docked.ts";
import { listKeys } from "../model/list-keys.ts";
import { useDisplay } from "../redact-context.ts";
import type { Shell } from "../shell.ts";
import { useHover } from "../theme/hover.ts";
import { Indent } from "../theme/indent.tsx";
import { NEST } from "../theme/spacing.ts";
import { Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";
import { Docked, hints } from "./docked-window.tsx";
import { whenLabel } from "./when.ts";

/** One row of the /resume tab view: a tab, or one of its dimmed earlier sessions. */
export type RunTabRow =
  | { kind: "tab"; tab: number; summary: TabSummary }
  | { kind: "earlier"; tab: number; sessionId: string; line: string };

export function runTabRows(run: RunSummary): RunTabRow[] {
  return run.tabs.flatMap((summary, tab): RunTabRow[] => [
    { kind: "tab", tab, summary },
    ...summary.earlier.map((e) => ({ kind: "earlier" as const, tab, ...e })),
  ]);
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The muted line under a run or tab: when, then the counts that are not zero. */
function detailLine(when: number, now: number, tabs: number | undefined, loops: number): string {
  return [
    whenLabel(when, now),
    tabs === undefined ? undefined : plural(tabs, "tab"),
    loops > 0 ? plural(loops, "open loop") : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}

function TwoLineRow(props: {
  here: boolean;
  line: string;
  detail: string;
  dim?: boolean;
  onPick?(): void;
}) {
  const t = useTheme();
  const { show } = useDisplay();
  const hover = useHover();
  return (
    <box
      flexDirection="column"
      backgroundColor={props.here ? t.sel : hover.hovered() ? t.hover : undefined}
      onMouseDown={() => props.onPick?.()}
      {...hover.handlers}
    >
      <text wrapMode="none" truncate>
        <Span fg={props.here ? t.accent : t.subtle}>{props.here ? "› " : "  "}</Span>
        <Span fg={props.here ? t.fg : props.dim ? t.subtle : t.muted}>
          {clip(show(props.line), 90)}
        </Span>
      </text>
      <Show when={props.detail}>
        <text fg={t.subtle} wrapMode="none" truncate>{`  ${props.detail}`}</text>
      </Show>
    </box>
  );
}

/** The /resume run list: two lines per run, a blank line between runs. */
export function RunListBody(props: {
  runs: RunSummary[];
  cursor: number;
  now: number;
  /** The tab view of this run, when → was pressed. */
  open?: number;
  note?: string;
  /** A click on row i (0-based): move there and choose it. */
  onPick?(i: number): void;
}) {
  const t = useTheme();
  const { show } = useDisplay();
  const opened = () => (props.open === undefined ? undefined : props.runs[props.open]);
  return (
    <box flexDirection="column" marginBottom={1}>
      <Show
        when={opened()}
        fallback={
          <For each={props.runs}>
            {(r, i) => (
              <box flexDirection="column" marginTop={i() === 0 ? 0 : 1}>
                <TwoLineRow
                  here={i() === props.cursor}
                  line={r.line}
                  detail={detailLine(r.run.updatedAt, props.now, r.tabs.length, r.openLoops)}
                  onPick={() => props.onPick?.(i())}
                />
              </box>
            )}
          </For>
        }
      >
        {(run: () => RunSummary) => (
          <For each={runTabRows(run())}>
            {(row, i) => (
              <box
                flexDirection="column"
                marginTop={i() === 0 || row.kind === "earlier" ? 0 : 1}
                paddingLeft={row.kind === "earlier" ? NEST : 0}
              >
                <TwoLineRow
                  here={i() === props.cursor}
                  dim={row.kind === "earlier"}
                  line={row.kind === "tab" ? row.summary.line : row.line}
                  detail={
                    row.kind === "tab"
                      ? detailLine(
                          row.summary.tab.lastActiveAt,
                          props.now,
                          undefined,
                          row.summary.openLoops,
                        )
                      : ""
                  }
                  onPick={() => props.onPick?.(i())}
                />
              </box>
            )}
          </For>
        )}
      </Show>
      <Show when={props.note}>
        <Indent>
          <text fg={t.subtle} marginTop={1}>
            {show(props.note ?? "")}
          </text>
        </Indent>
      </Show>
    </box>
  );
}

export function runsWindow(shell: Shell): RigWindow {
  const { actions, docked } = shell;
  const [cursor, setCursor] = createSignal(0);
  /** The run whose tabs show, when → was pressed. */
  const [open, setOpen] = createSignal<number>();
  const [items, setItems] = createSignal<RunSummary[]>();
  const [error, setError] = createSignal<string>();
  actions
    .listRuns()
    .then((runs) => setItems(runs))
    .catch((failure: unknown) =>
      batch(() => {
        setItems([]);
        setError(failure instanceof Error ? failure.message : String(failure));
      }),
    );
  const note = () => {
    if (error()) return `Couldn't list earlier runs: ${error()}`;
    if (items() === undefined) return "Loading earlier runs…";
    return items()?.length === 0 ? "No earlier runs in this project yet." : undefined;
  };
  /** Esc and ←: from a run's tabs back to the run list, with the cursor on that run. */
  const leaveTabs = () => {
    const run = open();
    if (run === undefined) return false;
    batch(() => {
      setOpen(undefined);
      setCursor(run);
    });
    return true;
  };
  /** Restores the row, or with `fresh` also offers a fresh start from it. */
  const choose = (fresh: boolean) => {
    const run = items()?.[open() ?? cursor()];
    if (!run) return;
    if (open() === undefined) {
      docked.close();
      if (fresh) actions.freshStartFrom(run.run.id);
      else actions.restoreRun(run.run.id);
      return;
    }
    const row = runTabRows(run)[cursor()];
    if (!row) return;
    docked.close();
    if (row.kind === "tab") {
      if (fresh) actions.freshStartFrom(run.run.id, row.tab);
      else actions.restoreTab(run.run.id, row.tab);
    } else if (fresh) actions.freshStartFromSession(row.sessionId);
    else actions.resume(row.sessionId);
  };
  return {
    kind: "runs",
    onEscape: leaveTabs,
    onKey(key) {
      const run = items()?.[open() ?? cursor()];
      if (!run) return;
      const rows = open() === undefined ? (items()?.length ?? 0) : runTabRows(run).length;
      if (listKeys(key, rows, cursor(), setCursor)) return;
      if (key.name === "return") choose(false);
      else if (key.sequence === "f") choose(true);
      else if (key.name === "left") leaveTabs();
      else if (key.name === "right" && open() === undefined && run.tabs.length > 0) {
        batch(() => {
          setOpen(cursor());
          setCursor(0);
        });
      }
    },
    view: () => (
      <Docked
        shell={shell}
        title="resume"
        footer={hints(
          shell,
          open() === undefined
            ? "enter restore · → tabs · f fresh start"
            : "enter restore · ← runs · f fresh start",
        )}
      >
        <RunListBody
          runs={items() ?? []}
          cursor={cursor()}
          now={shell.clock()}
          open={open()}
          note={note()}
          onPick={(row) => {
            setCursor(row);
            docked.focus();
            choose(false);
          }}
        />
      </Docked>
    ),
  };
}
