/** What the screen reads about the tab in view: its session, model, mode and waiting requests. */
import { type Accessor, createMemo } from "solid-js";
import type { BootInput } from "../../detectors/boot-health.ts";
import type { ConfigOption } from "../../state/events.ts";
import { currentChoiceName, effortLabel } from "../../state/session-info.ts";
import type { TranscriptItem } from "../../state/transcript.ts";
import type { WaitingRequest } from "../../state/waiting.ts";
import type { SessionView } from "../session-view.ts";
import type { TabsModel } from "../tabs-model.ts";
import type { turnActor } from "../theme/turn-light.ts";

export interface ActiveSession {
  tabs: TabsModel;
  view(): SessionView;
  tabId: Accessor<string>;
  busy(): boolean;
  /** Ids of the subagents still running. */
  runningAgents(): string[];
  /** Whose move it is: the foot stripes' colour. */
  turn(): Parameters<typeof turnActor>[0];
  options(): ConfigOption[];
  option(id: string): ConfigOption | undefined;
  /** The tab's local model id, when it is a local-profile tab. */
  localModel(): string | undefined;
  /** The shown names. */
  model(): string | undefined;
  mode(): string | undefined;
  effort(): string | undefined;
  /** What the agent waits on, oldest first, and the transcript row of the first. */
  requests(): readonly WaitingRequest[];
  firstRequest(): WaitingRequest | undefined;
  requestItem: Accessor<TranscriptItem | undefined>;
  /** The last row is a failure that `r` can retry. */
  retryable(): boolean;
  /** When the main session was last prompted. */
  lastPromptAt(): number | undefined;
  /** For the boot checks: ready once it has an id, failed on a failure row before that. */
  start(): BootInput["session"];
}

export function createActiveSession(tabs: TabsModel): ActiveSession {
  // The model always has an active tab while the App is mounted; closing the last one quits.
  const view = () => tabs.active()?.view as SessionView;
  const busy = () => view().info().busy;
  const requests = () => view().waiting().requests;
  const firstRequest = () => requests()[0];
  const options = () => view().info().configOptions;
  const localModel = () => {
    const state = tabs.tabs();
    return state.tabs.find((tab) => tab.id === state.activeId)?.model;
  };
  // The adapter's model option lists Claude's models, not the local one.
  const model = () => {
    const local = localModel();
    return local === undefined ? currentChoiceName(options(), "model") : tabs.modelName(local);
  };
  return {
    tabs,
    view,
    tabId: createMemo(() => tabs.active()?.id ?? ""),
    busy,
    runningAgents() {
      const agents = view().subagents();
      return agents.order.filter((id) => agents.byId[id]?.status === "running");
    },
    turn: () => ({
      waiting: requests().length > 0,
      // Only inside a turn: a cancelled turn can leave a tool with no final status.
      toolRunning:
        busy() &&
        view()
          .transcript()
          .items.some(
            (i) => i.kind === "tool" && (i.status === "pending" || i.status === "in_progress"),
          ),
      busy: busy(),
    }),
    options,
    option: (id) => options().find((o) => o.id === id),
    localModel,
    model,
    mode: () => currentChoiceName(options(), "mode") ?? view().info().modeId,
    // Local tabs have no effort option, so they show none.
    effort: () => (localModel() === undefined ? effortLabel(options()) : undefined),
    requests,
    firstRequest,
    requestItem: createMemo(() => {
      const r = firstRequest();
      if (!r) return undefined;
      const tr = view().transcript();
      const at = tr.index[`permission:${r.toolCallId}`] ?? tr.index[`question:${r.toolCallId}`];
      return at === undefined ? undefined : tr.items[at];
    }),
    retryable() {
      const last = view().transcript().items.at(-1);
      return last?.kind === "failure" && last.recovery !== "none";
    },
    lastPromptAt() {
      const { items, times } = view().transcript();
      const last = items.findLast((item) => item.kind === "user");
      return last === undefined ? undefined : times[last.key]?.startedAt;
    },
    start() {
      const state = tabs.tabs();
      if (state.tabs.find((tab) => tab.id === state.activeId)?.sessionId !== undefined) {
        const name = model();
        return name === undefined ? { status: "ready" } : { status: "ready", model: name };
      }
      const failure = view()
        .transcript()
        .items.findLast((item) => item.kind === "failure");
      return failure?.kind === "failure"
        ? { status: "failed", failure: failure.message }
        : { status: "starting" };
    },
  };
}
