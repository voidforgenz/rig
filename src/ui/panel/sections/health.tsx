/** HEALTH: Rig's own start-up checks, then how the current turn is going. */

import { For, Show } from "solid-js";
import type { BootCheck, CheckStatus } from "../../../detectors/boot-health.ts";
import type { HealthMetrics, HealthSignal } from "../../../detectors/health.ts";
import { clip, elapsed, pad } from "../../../text/format.ts";
import { useDisplay } from "../../redact-context.ts";
import { Indent } from "../../theme/indent.tsx";
import { MARK } from "../../theme/spacing.ts";
import { Span } from "../../theme/span.tsx";
import { useTheme } from "../../theme/theme-context.ts";
import { signalId } from "../nav.ts";
import type { PanelProps } from "../props.ts";
import { FlagRow } from "../rows.tsx";
import type { PanelSection, SectionProps } from "../section.ts";

const BOOT_MARKS: Record<CheckStatus, string> = { ok: "✓", warn: "▲", fail: "✗", pending: "◌" };

const BOOT_LABEL = 10;

/** A check's name in its row; the two that share a section's name read as the thing checked. */
const BOOT_NAMES: Record<BootCheck["id"], string> = {
  claude: "claude",
  account: "account",
  config: "config",
  git: "git",
  observer: "runner",
  notes: "notes.md",
};

/** Rig's own checks, one row each: mark, name, then what was found. */
function BootBody(props: { inner: number; checks: BootCheck[] }) {
  const t = useTheme();
  const { show } = useDisplay();
  const tone = (status: CheckStatus) =>
    status === "ok" ? t.ok : status === "warn" ? t.warn : status === "fail" ? t.danger : t.muted;
  return (
    <box flexDirection="column">
      <For each={props.checks}>
        {(check) => (
          <text wrapMode="none">
            <Span fg={tone(check.status)}>{`${BOOT_MARKS[check.status]} `}</Span>
            <Span fg={t.muted}>{pad(BOOT_NAMES[check.id], BOOT_LABEL)}</Span>
            <Span
              fg={check.status === "warn" || check.status === "fail" ? tone(check.status) : t.fg}
            >
              {clip(show(check.detail), props.inner - BOOT_LABEL - MARK)}
            </Span>
          </text>
        )}
      </For>
    </box>
  );
}

/** How many boot checks passed, for the band: `5/6 ok`. */
function bootKey(checks: BootCheck[]): string {
  return `${checks.filter((c) => c.status === "ok").length}/${checks.length} ok`;
}

const METRIC_LABEL = 14;

function Metric(props: { inner: number; label: string; value: string; warn?: boolean }) {
  const t = useTheme();
  return (
    <Indent>
      <text wrapMode="none">
        <Span fg={t.muted}>{pad(props.label, METRIC_LABEL)}</Span>
        <Span fg={props.warn ? t.warn : t.fg}>{clip(props.value, props.inner - METRIC_LABEL)}</Span>
      </text>
    </Indent>
  );
}

function HealthBody(props: {
  /** The full body width, marker slot included; metrics take it less the slot. */
  inner: number;
  metrics: HealthMetrics;
  signals: HealthSignal[];
  selected?: string;
  onTarget?(id: string): void;
}) {
  const t = useTheme();
  const { show } = useDisplay();
  const m = () => props.metrics;
  const maxEdits = () => {
    const e = m().maxEdits;
    return e ? `${e.count} · ${show(e.path)}` : "-";
  };
  const failing = () => m().failedCommands + m().failedTests;
  return (
    <box flexDirection="column">
      <Show when={props.signals.length > 0}>
        <box flexDirection="column" marginBottom={1}>
          <For each={props.signals}>
            {(s) => (
              <FlagRow
                inner={props.inner}
                id={signalId(s)}
                glyph={t.warn}
                label={s.label}
                selected={props.selected === signalId(s)}
                onClick={() => props.onTarget?.(signalId(s))}
              />
            )}
          </For>
        </box>
      </Show>
      <Metric inner={props.inner - MARK} label="turn" value={elapsed(m().turnMs)} />
      <Metric inner={props.inner - MARK} label="tool calls" value={String(m().toolCalls)} />
      <Metric inner={props.inner - MARK} label="max edits" value={maxEdits()} />
      <Metric
        inner={props.inner - MARK}
        label="failing"
        value={`${m().failedCommands} cmd · ${m().failedTests} test`}
        warn={failing() > 0}
      />
      <Metric
        inner={props.inner - MARK}
        label="last message"
        value={`${elapsed(m().sinceUserMs)} ago`}
      />
    </box>
  );
}

/** A signal; or, before the first turn's metrics, a start-up check that warned or failed. */
const inTrouble = ({ health }: PanelProps) =>
  health.signals.length > 0 ||
  (health.metrics === undefined &&
    health.boot.some((c) => c.status === "warn" || c.status === "fail"));

function Body(props: SectionProps) {
  return (
    <Show
      when={props.panel.health.metrics}
      fallback={<BootBody inner={props.inner + MARK} checks={props.panel.health.boot} />}
    >
      {(metrics: () => HealthMetrics) => (
        <HealthBody
          inner={props.inner + MARK}
          metrics={metrics()}
          signals={props.panel.health.signals}
          selected={props.panel.selected}
          onTarget={props.panel.onTarget}
        />
      )}
    </Show>
  );
}

export const healthSection: PanelSection = {
  name: "health",
  owner: "rig",
  quiet: (panel) => !inTrouble(panel),
  tone: (panel) => (inTrouble(panel) ? "warn" : "muted"),
  keys({ health }) {
    if (health.metrics) return [{ text: elapsed(health.metrics.turnMs) }];
    return health.boot.length ? [{ text: bootKey(health.boot) }] : undefined;
  },
  Body,
};
