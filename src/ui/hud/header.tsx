import { useTerminalDimensions } from "@opentui/solid";
import { For, Show } from "solid-js";
import type { GitStatus } from "../../git/status.ts";
import { badgeOf, type Tab, type TabsState } from "../../state/tabs.ts";
import type { WaitingState } from "../../state/waiting.ts";
import { clip, elapsed, spinnerFrame, stripe } from "../../text/format.ts";
import { useDisplay } from "../redact-context.ts";
import { useHover } from "../theme/hover.ts";
import { fadeRuns, pulse } from "../theme/motion.ts";
import { GUTTER } from "../theme/spacing.ts";
import { Bold, Chip, Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";

/** Long branch names give way so the tabs keep their room. */
const BRANCH_MAX = 32;
/** Columns before the first tab: the gutter, `R I G`, three spaces. */
const WORDMARK = `${" ".repeat(GUTTER)}R I G   `;
/** Share of the stripe that fades through the three colours; the rest is `subtle`. */
const STRIPE_FADE = 0.6;
/** Cells a tab's name gets; the active tab's may grow to ACTIVE_NAME_MAX into the stripe's room. */
const TAB_NAME_MAX = 18;
const ACTIVE_NAME_MAX = 40;
/** Stripe cells kept when the active tab's name grows. */
const STRIPE_MIN = 4;

type Token = "muted" | "subtle" | "ok" | "danger";

/** The git status as coloured runs, `⎇ branch` first: the branch, then everything that can drop. */
export function gitSummary(
  status: GitStatus,
  show: (text: string) => string = (text) => text,
): Array<{ text: string; token: Token }> {
  const out: Array<{ text: string; token: Token }> = [
    { text: `⎇ ${clip(show(status.branch), BRANCH_MAX)}`, token: "muted" },
  ];
  if (status.detached) out.push({ text: " (detached)", token: "subtle" });
  const arrows = [status.ahead ? `↑${status.ahead}` : "", status.behind ? `↓${status.behind}` : ""]
    .filter(Boolean)
    .join(" ");
  if (arrows) out.push({ text: ` ${arrows}`, token: "subtle" });
  if (status.files > 0)
    out.push({
      text: ` · ${status.files} ${status.files === 1 ? "file" : "files"}`,
      token: "subtle",
    });
  if (status.added > 0) out.push({ text: ` +${status.added}`, token: "ok" });
  if (status.deleted > 0) out.push({ text: ` −${status.deleted}`, token: "danger" });
  return out;
}

/** The text a tab shows apart from its badge, so the width is known before drawing. */
function tabLabel(
  tab: Tab,
  i: number,
  cap: number,
  show: (text: string) => string,
): { num: string; name: string; local: boolean } {
  return {
    num: String(i + 1),
    name: clip(show(tab.title), cap),
    local: tab.profile === "local",
  };
}

/** Terminal columns a tab takes: ` 1 name`, optional ` local`, badge, trailing cell. */
function tabWidth(
  tab: Tab,
  i: number,
  active: boolean,
  badge: "permission" | "waiting" | undefined,
  extra: string,
  cap: number,
  show: (text: string) => string,
): number {
  const l = tabLabel(tab, i, cap, show);
  let w = 1 + l.num.length + 1 + Bun.stringWidth(l.name);
  if (tab.status === "running") w += 2;
  if (l.local) w += " local".length;
  if (active) w += Bun.stringWidth(extra);
  if (badge) w += active && badge === "permission" ? 4 : 2;
  return w + 1;
}

/**
 * The one-row header band (Console, refined): wordmark, one tab per live session (number,
 * name, `!` permission or `●` waiting badge), then project and git on the right. When the row is
 * full the git counts go first, then the branch, then the project; the tabs are never clipped.
 */
export function Header(props: {
  tabs: TabsState;
  waiting: Record<string, WaitingState>;
  /** The animation frame, for spinners and the permission chip's pulse. */
  frame: number;
  motion: boolean;
  project: string;
  git?: GitStatus | undefined;
  /** What the active tab is doing before it can answer; absent once it is ready. */
  progress?: string | undefined;
  /** When `progress` began, for its elapsed time. */
  progressSince?: number | undefined;
  now?: number;
  /** A click on tab i (0-based). */
  onSelect?(i: number): void;
}) {
  const t = useTheme();
  const { show } = useDisplay();
  const project = () => show(props.project);
  const dims = useTerminalDimensions();
  const badgeAt = (tab: Tab) => badgeOf(tab, props.waiting[tab.id] ?? { requests: [] });
  const extra = () =>
    props.progress === undefined
      ? ""
      : ` ${props.progress}${
          props.progressSince !== undefined && props.now !== undefined
            ? ` · ${elapsed(props.now - props.progressSince)}`
            : ""
        }`;
  const summary = () => (props.git ? gitSummary(props.git, show) : []);
  const rightWidth = (r: { project: string; git: Array<{ text: string }> }) =>
    Bun.stringWidth(r.project) +
    (r.git.length > 0 ? 2 + r.git.reduce((n, p) => n + Bun.stringWidth(p.text), 0) : 0) +
    GUTTER;
  const tabsAt = (activeCap: number) =>
    props.tabs.tabs.reduce((sum, tab, i) => {
      const active = tab.id === props.tabs.activeId;
      return (
        sum +
        tabWidth(tab, i, active, badgeAt(tab), extra(), active ? activeCap : TAB_NAME_MAX, show)
      );
    }, WORDMARK.length);
  /**
   * The active tab's name room: TAB_NAME_MAX plus the stripe cells spare beside the full right-hand
   * side with every name at the cap (keeping STRIPE_MIN), up to ACTIVE_NAME_MAX.
   */
  const activeCap = () => {
    const spare =
      dims().width -
      tabsAt(TAB_NAME_MAX) -
      rightWidth({ project: project(), git: summary() }) -
      1 -
      STRIPE_MIN;
    return Math.min(ACTIVE_NAME_MAX, TAB_NAME_MAX + Math.max(0, spare));
  };
  const tabsWidth = () => tabsAt(activeCap());
  /** Right-hand pieces that fit beside the tabs: project, then branch, then the git counts. */
  const right = () => {
    const room = dims().width - tabsWidth() - 1;
    const git = summary();
    const width = (parts: Array<{ text: string }>) =>
      parts.reduce((n, p) => n + Bun.stringWidth(p.text), 0);
    const tiers = [
      { project: project(), git },
      { project: project(), git: git.slice(0, 1) },
      { project: project(), git: [] },
    ];
    for (const tier of tiers) {
      const need =
        Bun.stringWidth(tier.project) + (tier.git.length > 0 ? 2 + width(tier.git) : 0) + GUTTER;
      if (need <= room) return tier;
    }
    return { project: "", git: [] };
  };
  const token = (k: Token) => t[k];
  /** Cells left for the stripe: what the tabs and the right-hand text leave, with a one-cell gap. */
  const stripeCells = () => {
    return Math.max(0, dims().width - tabsWidth() - rightWidth(right()) - 1);
  };
  const stripeRuns = () => {
    const cells = stripeCells();
    const fade = Math.round(cells * STRIPE_FADE);
    return {
      fade: fadeRuns(stripe(fade), t.fade),
      rest: stripe(cells - fade),
    };
  };
  return (
    <box flexDirection="row" height={1} flexShrink={0} overflow="hidden" backgroundColor={t.sunken}>
      <text wrapMode="none" flexShrink={0}>
        <Span>{" ".repeat(GUTTER)}</Span>
        <Bold fg={t.fade[0]}>R</Bold>
        <Span> </Span>
        <Bold fg={t.fade[1]}>I</Bold>
        <Span> </Span>
        <Bold fg={t.fade[2]}>G</Bold>
        <Span>{"   "}</Span>
      </text>
      <For each={props.tabs.tabs}>
        {(tab, i) => {
          const active = () => tab.id === props.tabs.activeId;
          const badge = () => badgeAt(tab);
          const hover = useHover();
          const label = () => tabLabel(tab, i(), active() ? activeCap() : TAB_NAME_MAX, show);
          return (
            <text
              wrapMode="none"
              flexShrink={0}
              bg={active() ? t.bg : hover.hovered() ? t.hover : undefined}
              onMouseDown={() => props.onSelect?.(i())}
              {...hover.handlers}
            >
              <Span> </Span>
              {active() ? (
                <Bold fg={t.accent}>{label().num}</Bold>
              ) : (
                <Span fg={t.subtle}>{label().num}</Span>
              )}
              <Span> </Span>
              <Show when={tab.status === "running"}>
                <Span fg={t.accent}>{`${spinnerFrame(props.frame)} `}</Span>
              </Show>
              {active() ? (
                <Bold fg={t.fg}>{label().name}</Bold>
              ) : (
                <Span fg={t.muted}>{label().name}</Span>
              )}
              <Show when={label().local}>
                <Span fg={t.accent}>{" local"}</Span>
              </Show>
              <Show when={active() && extra()}>
                <Span fg={t.muted}>{extra()}</Span>
              </Show>
              <Show when={badge()}>
                {active() && badge() === "permission" ? (
                  <>
                    <Span> </Span>
                    <Chip text="!" bg={pulse(t, t.warn, props.frame, props.motion)} />
                  </>
                ) : (
                  <Span fg={badge() === "permission" ? t.warn : t.accent}>
                    {badge() === "permission" ? " !" : " ●"}
                  </Span>
                )}
              </Show>
              <Span> </Span>
            </text>
          );
        }}
      </For>
      <box flexGrow={1} flexShrink={1} overflow="hidden">
        <text wrapMode="none">
          <For each={stripeRuns().fade}>{(run) => <Span fg={run.fg}>{run.text}</Span>}</For>
          <Span fg={t.subtle}>{stripeRuns().rest}</Span>
        </text>
      </box>
      <text wrapMode="none" flexShrink={0}>
        <Span fg={t.muted}>{right().project}</Span>
        <Show when={right().git.length > 0}>
          <Span>{"  "}</Span>
          <For each={right().git}>{(p) => <Span fg={token(p.token)}>{p.text}</Span>}</For>
        </Show>
        <Span>{" ".repeat(GUTTER)}</Span>
      </text>
    </box>
  );
}
