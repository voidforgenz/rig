import { type Accessor, For, Show } from "solid-js";
import type { GitStatus } from "../../git/status.ts";
import type { HousekeepingState } from "../../persist/housekeeping.ts";
import type { RunSummary } from "../../persist/run-summaries.ts";
import { ago } from "../../text/format.ts";
import { useDisplay } from "../redact-context.ts";
import { GUTTER, MARK } from "../theme/spacing.ts";
import { Bold, Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";

/** Most loops and runs the empty thread lists. */
export const START_LOOPS = 5;
export const START_RUNS = 3;

/** "acme-api · main · 3 uncommitted files"; parts that are unknown or zero are left out. */
function projectLine(project: string, git: GitStatus | undefined, show: (s: string) => string) {
  return [
    project === "" ? undefined : show(project),
    git ? show(git.branch) : undefined,
    git && git.files > 0 ? `${git.files} uncommitted file${git.files === 1 ? "" : "s"}` : undefined,
  ]
    .filter((p) => p !== undefined)
    .join(" · ");
}

/**
 * The empty thread's start screen: what is open and what ran last here. Read-only. Each
 * line is clipped to the thread, never wrapped.
 */
export function StartScreen(props: {
  project: string;
  git: GitStatus | undefined;
  loops: string[];
  /** Undefined while the runs load. */
  runs: RunSummary[] | undefined;
  now: number;
  housekeeping?: HousekeepingState | undefined;
}) {
  const t = useTheme();
  const { show } = useDisplay();
  /** Proposed memories to decide on. */
  const memories = () => (props.housekeeping?.on ? props.housekeeping.waiting.length : 0);
  const clipped = (fg: string, children: unknown) => (
    <box paddingLeft={MARK}>
      <text fg={fg} wrapMode="none">
        {children as string}
      </text>
    </box>
  );
  return (
    <box flexDirection="column" flexShrink={0} paddingX={GUTTER} paddingTop={1} overflow="hidden">
      {clipped(t.muted, projectLine(props.project, props.git, show))}
      <text> </text>
      <box paddingLeft={MARK}>
        <text wrapMode="none">
          <Bold fg={t.fg}>next up</Bold>
          <Span fg={t.subtle}>{"   from .rig/open-loops.md"}</Span>
        </text>
      </box>
      <Show when={props.loops.length > 0} fallback={clipped(t.subtle, "nothing open")}>
        <For each={props.loops.slice(0, START_LOOPS)}>
          {(loop) => (
            <text wrapMode="none">
              <Span fg={t.you}>{"▸ "}</Span>
              <Span fg={t.fg}>{show(loop)}</Span>
            </text>
          )}
        </For>
      </Show>
      <text> </text>
      <box paddingLeft={MARK}>
        <text wrapMode="none">
          <Bold fg={t.fg}>recent runs</Bold>
          <Span fg={t.subtle}>{"   /resume to pick one"}</Span>
        </text>
      </box>
      <Show when={props.runs !== undefined} fallback={clipped(t.subtle, "loading…")}>
        <Show
          when={(props.runs ?? []).length > 0}
          fallback={clipped(t.subtle, "no earlier runs here yet")}
        >
          <For each={(props.runs ?? []).slice(0, START_RUNS)}>
            {(r) => (
              <box flexDirection="row" height={1}>
                <box flexGrow={1} flexShrink={1} overflow="hidden" paddingLeft={MARK}>
                  <text fg={t.fg} wrapMode="none">
                    {show(r.line)}
                  </text>
                </box>
                <text fg={t.muted} wrapMode="none" flexShrink={0}>
                  {`  ${ago(new Date(r.run.updatedAt).toISOString(), props.now) ?? ""}`}
                </text>
              </box>
            )}
          </For>
        </Show>
      </Show>
      <Show when={memories()}>
        {(n: Accessor<number>) => (
          <>
            <text> </text>
            <box paddingLeft={MARK}>
              <text wrapMode="none">
                <Bold fg={t.fg}>{`${n()} ${n() === 1 ? "memory" : "memories"} to review`}</Bold>
                <Span fg={t.subtle}>{"   /housekeeping"}</Span>
              </text>
            </box>
          </>
        )}
      </Show>
    </box>
  );
}
