/**
 * The screen. `App` builds the pieces in `model/`, hands them to each other, and lays out what they
 * draw. A new window, command, shortcut or panel section goes in its own list, not here.
 */
import type { ImageRenderProtocol, ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard, usePaste, useRenderer, useTerminalDimensions } from "@opentui/solid";
import { type Accessor, createMemo, createSignal, onCleanup, Show } from "solid-js";
import { type HealthThresholds, healthSignals } from "../detectors/health.ts";
import type { GitStatus } from "../git/status.ts";
import type { ProjectConfig } from "../persist/config.ts";
import { clampWidth, type Layout } from "../persist/layout.ts";
import type { BuildInfo } from "../platform/build-info.ts";
import type { RunnerState } from "../runner/runner.ts";
import { type ContextBreakdown, hudContext } from "../state/context.ts";
import type { ImageRef } from "../state/events.ts";
import type { Notes } from "../state/notes.ts";
import type { Limits } from "../state/usage.ts";
import type { Housekeeping, PluginOffer, RigActions, Updates } from "./actions.ts";
import { commandSet } from "./commands.ts";
import { Header } from "./hud/header.tsx";
import { HUD_COMPACT_BELOW, Hud } from "./hud/hud.tsx";
import { AttachmentStrip } from "./input/attachments.tsx";
import { FOOT_ROWS, PanelFoot, sessionClock } from "./input/feet.tsx";
import { COMMAND_STYLE, CommandPopup, INPUT_SURROUND, InputBlock } from "./input/input-block.tsx";
import { TickerColumn } from "./input/ticker-column.tsx";
import { handleKey, handlePaste } from "./keys.ts";
import { createActiveSession } from "./model/active-session.ts";
import { createAttachments } from "./model/attachments.ts";
import { autoFocus } from "./model/auto-focus.ts";
import { createChord } from "./model/chord.ts";
import { copyOnRelease } from "./model/copy-selection.ts";
import { createFocus } from "./model/docked.ts";
import { createArrivals, createFrames } from "./model/frames.ts";
import { createHint } from "./model/hint.ts";
import { createLastInput } from "./model/last-input.ts";
import { createLayout } from "./model/layout.ts";
import { createOpenRows } from "./model/open-rows.ts";
import { keepTime } from "./model/pace.ts";
import { createPanelData } from "./model/panel-data.ts";
import { createPanelNav } from "./model/panel-nav.ts";
import { createPeeking } from "./model/peeking.ts";
import { createPrompt } from "./model/prompt.ts";
import { createQuestion } from "./model/question.ts";
import { createQuitKey } from "./model/quit-key.ts";
import { createRedaction, type RedactSettings } from "./model/redaction.ts";
import { createProjectScore } from "./model/score.ts";
import { createStartRuns } from "./model/start-runs.ts";
import { createTray } from "./model/tray.ts";
import { createUnread } from "./model/unread.ts";
import { Panel } from "./panel/panel.tsx";
import { PanelStrip } from "./panel/panel-strip.tsx";
import { ResizeEdge } from "./panel/resize-edge.tsx";
import { autoFoldedSections } from "./panel/sections/index.ts";
import { RedactProvider } from "./redact-context.ts";
import type { Shell } from "./shell.ts";
import type { TabsModel } from "./tabs-model.ts";
import { GUTTER } from "./theme/spacing.ts";
import { createSyntax } from "./theme/syntax.ts";
import type { Theme } from "./theme/theme.ts";
import { ThemeContext } from "./theme/theme-context.ts";
import { turnActor, turnLightColour } from "./theme/turn-light.ts";
import { activity, createSince } from "./transcript/liveness.ts";
import { Thread } from "./transcript/thread.tsx";
import { YourMoveTray } from "./transcript/tray.tsx";
import { sessionStart, turnNumber } from "./transcript/turns.ts";
import { offerFreshStart } from "./windows/fresh-start.tsx";
import { offerPlugins } from "./windows/plugin-offer.tsx";
import { previewWindow } from "./windows/preview.tsx";
import { createRequestDock } from "./windows/request.tsx";
import { StartScreen } from "./windows/start-screen.tsx";
import { offerTrust } from "./windows/trust-config.tsx";

export interface AppProps {
  tabs: TabsModel;
  theme: Theme;
  /** From config.toml's theme.motion: the 90 ms frame clock and animated chrome. */
  motion?: boolean;
  project: string;
  actions: RigActions;
  now?: () => number;
  /** From config.toml's [health]. */
  thresholds?: HealthThresholds;
  /** How many warnings reading config.toml gave, for the boot checks. */
  configWarnings?: number;
  /** The project's own `.rig/config.toml` as boot read it; untrusted, Rig offers to trust it. */
  projectConfig?: ProjectConfig;
  /** Third-party plugins /do calls that Claude Code lacks (bundle/plugin-offer.ts); set once known. */
  pluginOffer?: () => PluginOffer | undefined;
  /** Memories proposed from finished sessions; none without Claude Code. */
  housekeeping?: Housekeeping;
  /** From config.toml's [images]; OpenTUI's auto draws blocks inside tmux. */
  imageProtocol?: ImageRenderProtocol;
  /** The working directory's git status; no line outside a repo. */
  git?: () => GitStatus | undefined;
  /** Rig's own source changed since launch; the input hint offers /reload. */
  rigUpdated?: () => boolean;
  updates?: Updates;
  /** Rig's commit and Claude Code's version, for the HUD. */
  build?: () => BuildInfo;
  /** The project notes; empty when absent. */
  notes?: () => Notes;
  /** The project's unticked open loops; the start screen's next up. */
  loops?: () => string[];
  /** The model server's state, for the OBSERVER band; none when the observer is off. */
  runner?: () => RunnerState | undefined;
  /** Why the observer is off, in place of its "observer off" caption. */
  observerNote?: string;
  /** The account's plan limits (side session `/usage` plus live updates); undefined until known. */
  limits?: () => Limits | undefined;
  /** A tab's last `/context` breakdown (reactive); none on local tabs, or until one lands. */
  breakdown?: (tabId: string) => ContextBreakdown | undefined;
  /** The saved panel layout and where to persist changes to it. */
  layout?: { initial: Layout; save(layout: Layout): void };
  redact: RedactSettings;
  /** The project score file (`scorePath`); a failed write goes to `onError`. Not kept when absent. */
  score?: { path: string; onError?(message: string): void };
}

export const MIN_COLUMNS = 80;
export const MIN_ROWS = 24;
/** The narrow-mode overlay starts under the strip (one row at the top of the area below the header). */
const OVERLAY_TOP = 1;

export function App(props: AppProps) {
  const renderer = useRenderer();
  copyOnRelease();
  const dims = useTerminalDimensions();
  const now = props.now ?? Date.now;
  const t = props.theme;
  const { actions } = props;
  const motion = () => props.motion ?? false;
  const notes = () => props.notes?.() ?? { text: "" };
  const imageProtocol = props.imageProtocol ?? "auto";

  const active = createActiveSession(props.tabs);
  const { view, busy } = active;
  const redaction = createRedaction(props.redact, {
    branch: () => props.git?.()?.branch,
    sessionIds: () => props.tabs.tabs().tabs.flatMap((tab) => tab.sessionId ?? []),
    transcripts() {
      const subagents = view().subagents();
      return [
        view().transcript(),
        ...subagents.order.flatMap((id) => subagents.byId[id]?.transcript ?? []),
      ];
    },
    notice: actions.notice,
  });
  const syntax = createSyntax(t, renderer, COMMAND_STYLE);
  onCleanup(() => syntax.destroy?.());

  // --- What has the keys, and what is docked ---
  const inputEmpty = () => prompt.empty();
  const focus = createFocus({
    requested: () => active.firstRequest() !== undefined,
    inputEmpty,
  });
  const { docked, setFocus } = focus;
  const windowShown = () => docked.window() !== undefined || active.firstRequest() !== undefined;
  const tooSmall = () => dims().width < MIN_COLUMNS || dims().height < MIN_ROWS;

  // --- Time and motion ---
  const frames = createFrames(now);
  const { tick, clock } = frames;
  const arrivals = createArrivals(active, tick);

  // --- The pieces of the screen ---
  const tray = createTray(active, (text) => renderer.copyToClipboardOSC52(text));
  const score = createProjectScore({ active, file: props.score, now, tick, motion });
  const layout = createLayout({
    saved: props.layout,
    columns: () => dims().width,
    tick,
    quiet: () => autoFoldedSections(panelData()),
  });
  const narrow = () => layout.panel().narrow;
  const attachments = createAttachments({
    actions,
    setFocus,
    preview: (index) =>
      docked.open(previewWindow(shell, { source: "pending", index, fromStrip: true })),
  });
  const { pending } = attachments;
  const shell: Shell = {
    actions,
    active,
    docked,
    clock,
    bodyRows: () => Math.max(3, Math.floor(dims().height / 2) - 8),
    inputEmpty,
    redaction,
    attachments,
    notes,
    projectConfig: props.projectConfig,
    pluginOffer: () => props.pluginOffer?.(),
    housekeeping: props.housekeeping,
    updates: props.updates,
    imageProtocol,
  };
  const prompt = createPrompt({
    active,
    commands: commandSet(
      () => shell,
      () => view().info().commands,
    ),
    completing: () => focus.focus() === "input" && !docked.window(),
    pending,
    send(text) {
      tray.hide();
      actions.prompt(text, attachments.take());
    },
  });
  const chord = createChord();
  const unread = createUnread({
    ...{ active, actions, prompt, attachments },
    focusInput: () => setFocus("input"),
    onSend: tray.hide,
  });
  // An empty thread, an empty input and nothing docked.
  const startShown = () =>
    view().transcript().items.length === 0 && prompt.text() === "" && !windowShown();
  const startRuns = createStartRuns(active.tabId, startShown, actions);
  const question = createQuestion({
    active,
    actions,
    focused: docked.focused,
    covered: () => docked.window() !== undefined,
  });
  const request = createRequestDock({ shell, question, frames, motion: motion(), syntax });
  autoFocus({ active, focus, tray, inputEmpty });
  offerTrust(shell);
  offerPlugins(shell);
  offerFreshStart(shell);

  // --- The thread ---
  let transcriptBox: ScrollBoxRenderable | undefined;
  const [expanded, setExpanded] = createSignal(false);
  const openRows = createOpenRows(active.tabId);
  const peeking = createPeeking(active);
  /** The running turn's activity for this frame, shared by the thread, the footer and its hint room. */
  const liveActivity = createMemo(() =>
    busy()
      ? {
          ...activity({
            items: view().transcript().items,
            times: view().transcript().times,
            lastUpdateAt: view().activity().lastUpdateAt,
            waiting: active.requests().length > 0,
            now: clock(),
          }),
          frame: tick(),
          motion: motion(),
        }
      : undefined,
  );

  // --- The panel ---
  const signals = () => healthSignals(view().health(), clock(), props.thresholds);
  const panel = createPanelNav({
    active,
    layout,
    focus,
    signals,
    waiting: () => Object.values(props.tabs.waiting()).some((w) => w.requests.length > 0),
    windowShown,
    transcriptBox: () => transcriptBox,
    rows: openRows,
    peek: peeking.open,
  });
  const runnerPhase = () => {
    const phase = props.runner?.()?.phase;
    return phase === "ready" || phase === "stopped" ? undefined : phase;
  };
  /** The panel's props bar the cursor, which is itself built from the sections these fold. */
  const panelData = createPanelData({
    active,
    frames,
    layout,
    nav: panel,
    score,
    syntax,
    project: props.project,
    motion: motion(),
    notes,
    signals,
    windowFocused: docked.focused,
    runner: () => props.runner?.(),
    runnerPhase,
    observerNote: props.observerNote,
    limits: () => props.limits?.(),
    git: () => props.git?.(),
    configWarnings: props.configWarnings ?? 0,
    configUntrusted: props.projectConfig?.trusted === false,
  });
  const panelProps = () => ({ ...panelData(), selected: panel.selected() });

  keepTime({
    active,
    frames,
    arrivals,
    layout,
    score,
    tray,
    motion,
    preparing: () => runnerPhase() !== undefined,
  });

  // --- Header, HUD and footer ---
  const progress = () => props.tabs.progress()[active.tabId()];
  const progressSince = createSince(
    () => (progress() === undefined ? undefined : active.tabId()),
    clock,
  );
  /** The active tab's `/context` breakdown, if one landed. */
  const breakdown = () => props.breakdown?.(active.tabId());
  /** The HUD's context reading: usage first, the probe's tokens line only without one. */
  const context = () => hudContext(view().context(), breakdown());
  /** The plan limits, re-read each clock tick so reset labels and live overrides stay current. */
  const limits = createMemo(
    () => {
      clock();
      return props.limits?.();
    },
    undefined,
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  /** Whose move it is: the foot stripes' colour. */
  const light = () => turnLightColour(t, turnActor(active.turn()));
  const threadColumns = () =>
    dims().width - layout.tickerCols() - (narrow() ? 0 : layout.panel().width);
  const hint = createHint({
    active,
    prompt,
    tray,
    activity: liveActivity,
    columns: threadColumns,
    quitting: () => quitKey.armed(),
    chord: chord.armed,
    updated: () => props.rigUpdated?.() === true,
    offer: () => props.updates?.status().offer,
  });

  // --- Keys and pastes ---
  const quitKey = createQuitKey(actions.pressCtrlC);
  const touch = createLastInput(active, actions, now);
  useKeyboard((key) =>
    handleKey(
      {
        shell,
        focus,
        attachments,
        panel,
        peeking,
        prompt,
        question,
        request,
        tray,
        chord,
        unread,
        windowShown,
        tooSmall,
        pressCtrlC: quitKey.press,
        expanded,
        setExpanded,
        touch,
      },
      key,
    ),
  );
  usePaste((event) => handlePaste({ focus, attachments, prompt }, event));

  // --- Layout ---
  /** The ticker column's measured height, for its rows over its foot. */
  const [tickerHeight, setTickerHeight] = createSignal<number>();
  const openPreview = (source: "pending" | { sent: ImageRef[] }, index: number) =>
    docked.open(previewWindow(shell, { source, index }));

  /** The tray, at the bottom of the ticker column (`compact`) when it shows, else above the input. */
  const trayView = (compact: boolean) => (
    <Show when={tray.shown()}>
      {(shown: Accessor<{ steps: string[] }>) => (
        <YourMoveTray
          steps={shown().steps}
          cursor={Math.min(tray.cursor(), shown().steps.length - 1)}
          focused={focus.focus() === "tray"}
          width={compact ? layout.tickerWidth() - 2 * GUTTER : threadColumns()}
          compact={compact}
          {...(compact ? { rows: (tickerHeight() ?? dims().height) - FOOT_ROWS } : {})}
          onFocus={() => setFocus("tray")}
          onPick={(i) => {
            tray.setCursor(i);
            setFocus("tray");
            tray.copy(i);
          }}
        />
      )}
    </Show>
  );

  const input = () => (
    <box
      flexShrink={0}
      backgroundColor={t.sunken}
      paddingTop={INPUT_SURROUND.top}
      paddingBottom={INPUT_SURROUND.bottom}
      paddingX={INPUT_SURROUND.x}
    >
      <InputBlock
        focused={focus.focus() === "input"}
        onFocus={() => (focus.focus() === "panel" ? panel.leave("input") : setFocus("input"))}
        hint={hint()}
        activity={liveActivity()}
        model={active.model()}
        effort={active.effort()}
        mode={active.mode()}
        modeId={active.option("mode")?.currentValue ?? view().info().modeId}
        onSubmit={prompt.submit}
        onPaste={attachments.onPaste}
        onTextChange={prompt.onChange}
        onCursorChange={prompt.setCursor}
        syntax={syntax}
        highlights={prompt.highlights()}
        ref={prompt.attach}
      />
    </box>
  );

  const panelColumn = () => (
    <box width={layout.panel().width} flexShrink={0} flexDirection="row" backgroundColor={t.sunken}>
      <ResizeEdge
        side="left"
        width={layout.panel().width}
        clamp={clampWidth}
        onResize={layout.setPanelWidth}
        onResizeEnd={layout.save}
      />
      <Panel
        {...panelProps()}
        width={layout.panel().width}
        foot={
          <PanelFoot
            clock={sessionClock(clock() - (score.since() ?? clock()))}
            added={score.added.shown()}
            removed={score.removed.shown()}
            since={score.since()}
            flashing={score.added.flashing() || score.removed.flashing()}
            width={layout.panel().width - 1 - 2 * GUTTER}
            light={light()}
          />
        }
      />
    </box>
  );

  return (
    <ThemeContext.Provider value={t}>
      <RedactProvider state={redaction.state} dictionary={redaction.dictionary}>
        <Show
          when={!tooSmall()}
          fallback={
            <box width="100%" height="100%" alignItems="center" justifyContent="center">
              <text fg={t.muted}>{`Rig needs at least ${MIN_COLUMNS}×${MIN_ROWS}`}</text>
            </box>
          }
        >
          <box flexDirection="column" width="100%" height="100%">
            <Header
              tabs={props.tabs.tabs()}
              waiting={props.tabs.waiting()}
              frame={tick()}
              motion={motion()}
              project={props.project}
              git={props.git?.()}
              progress={view().info().sessionId === "" ? (progress() ?? "starting") : undefined}
              progressSince={progressSince()}
              now={clock()}
              onSelect={(i) => {
                props.tabs.selectIndex(i);
                touch();
              }}
            />
            <box backgroundColor={t.sunken} flexShrink={0}>
              <Hud
                turn={turnNumber(view().transcript())}
                percent={context().percent}
                cost={view().context().cost}
                used={context().used}
                size={context().size}
                local={view().context().local}
                since={sessionStart(view().transcript())}
                now={clock()}
                limits={limits()}
                breakdown={breakdown()}
                build={props.build?.()}
                tasks={view().tasks().entries}
                carried={view().tasks().carried}
                compact={dims().height < HUD_COMPACT_BELOW}
              />
            </box>
            <box flexDirection="row" flexGrow={1}>
              <Show when={layout.ticker()}>
                <TickerColumn
                  active={active}
                  layout={layout}
                  score={score}
                  tick={tick}
                  motion={motion()}
                  height={tickerHeight() ?? dims().height}
                  onHeight={setTickerHeight}
                  tray={trayView(true)}
                  light={light()}
                />
              </Show>
              <box flexDirection="column" flexGrow={1} flexShrink={1}>
                <box flexDirection="column" flexGrow={1} flexShrink={1} backgroundColor={t.bg}>
                  <Show when={narrow()}>
                    <PanelStrip {...panelProps()} open={panel.overlay()} />
                  </Show>

                  <Thread
                    active={active}
                    frames={frames}
                    openRows={openRows}
                    peeking={peeking}
                    syntax={syntax}
                    motion={motion()}
                    expanded={expanded()}
                    activity={liveActivity()}
                    unread={unread}
                    arrivals={arrivals()}
                    liftedKey={tray.liftedKey()}
                    onBox={(box) => {
                      transcriptBox = box;
                    }}
                    onOpenImage={(images, index) => openPreview({ sent: images }, index)}
                    onOpenUrl={(url) => actions.openUrl(url)}
                  >
                    <Show when={startShown()}>
                      <StartScreen
                        project={props.project}
                        git={props.git?.()}
                        loops={props.loops?.() ?? []}
                        runs={startRuns()}
                        housekeeping={props.housekeeping?.state()}
                        now={now()}
                      />
                    </Show>
                  </Thread>

                  <Show when={docked.window()} keyed fallback={request.view()}>
                    {(window: NonNullable<ReturnType<typeof docked.window>>) => window.view()}
                  </Show>
                  <Show when={!layout.ticker()}>{trayView(false)}</Show>
                  <Show when={pending().length > 0 && docked.window()?.kind !== "preview"}>
                    <AttachmentStrip
                      images={pending()}
                      protocol={imageProtocol}
                      focused={focus.focus() === "strip"}
                      selected={attachments.cursor()}
                      onOpen={(index) => openPreview("pending", index)}
                    />
                  </Show>
                  <Show when={prompt.popup.open()}>
                    <CommandPopup
                      matches={prompt.popup.matches()}
                      total={prompt.popup.total()}
                      selected={prompt.popup.selected()}
                    />
                  </Show>
                </box>
                {input()}
              </box>
              <Show when={!narrow()}>{panelColumn()}</Show>
              <Show when={narrow() && panel.overlay()}>
                <box
                  position="absolute"
                  top={OVERLAY_TOP}
                  right={0}
                  bottom={0}
                  width={layout.panel().overlayWidth}
                  zIndex={20}
                  backgroundColor={t.sunken}
                  border={["left"]}
                  borderColor={t.accent}
                >
                  <Panel {...panelProps()} width={layout.panel().overlayWidth} />
                </box>
              </Show>
            </box>
          </box>
        </Show>
      </RedactProvider>
    </ThemeContext.Provider>
  );
}
