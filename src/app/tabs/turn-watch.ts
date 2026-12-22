/** What a tab's events set off: limits, context measures, open loops, the run record, offers. */
import type { ContextReading } from "../../persist/runs.ts";
import type { SessionController } from "../../session/controller.ts";
import type { EventLog } from "../../state/event-log.ts";
import { detectFinish, initialFinish } from "../../state/fresh-start.ts";
import { isHandoffPrompt } from "../../state/handoff.ts";
import type { ContextMeasure } from "./context-measure.ts";
import type { FreshStarts } from "./fresh-start.ts";
import type { AccountLimits } from "./limits.ts";
import { saveLoops } from "./recap.ts";
import type { RunRecorderModel } from "./run-record.ts";
import { type Sessions, type TabManagerOptions, type TabSession, tabOfLog } from "./types.ts";

/** The parts of the manager a session's events reach. */
export interface TurnParts {
  sessions: Sessions;
  limits: AccountLimits;
  context: ContextMeasure;
  record: RunRecorderModel;
  freshStarts: FreshStarts;
  now(): number;
}

export function watchTurns(
  opts: Pick<TabManagerOptions, "onEvents" | "onWarn" | "projectRoot">,
  parts: TurnParts,
  session: { log: EventLog; controller: SessionController; localModel: string | undefined },
): TabSession["finish"] {
  const { sessions, limits, context, record, freshStarts, now } = parts;
  const { log, controller, localModel } = session;
  /** The record's entry for the tab holding this session. */
  const metaOf = () => record.meta.get(tabOfLog(sessions, log) ?? "");
  /** The turn running is a hidden draft request (fresh start, handoff), not one the user sees. */
  let hiddenTurn = false;
  /**
   * A context reading newer than the run record. Usage updates stream through a turn, so the
   * record takes the reading at the turn end (or with any other sync), not on every update.
   */
  let readingUnsaved = false;
  // Only this session's own turns count: child sessions carry their own ids.
  const finish: TabSession["finish"] = {
    state: initialFinish(""),
    stop: log.subscribe((batch) => {
      opts.onEvents?.(batch);
      let refresh = false;
      let loopsDue = false;
      let reading: ContextReading | undefined;
      let turnEnded = false;
      let measureDue = false;
      for (const e of batch) {
        if (e.type === "rate_limit") limits.onEvent(e);
        // Local tabs too: their `used` is real (a restore keeps the preset size over `size`).
        if ("sessionId" in e && e.sessionId === controller.sessionId) {
          if (e.type === "usage") {
            const model = e.model ?? reading?.model;
            reading = { used: e.used, size: e.size, ...(model === undefined ? {} : { model }) };
          }
          if (e.type === "turn_end") turnEnded = true;
        }
        // Claude tabs only; child sessions carry their own ids.
        if (localModel !== undefined) continue;
        const own = "sessionId" in e && e.sessionId === controller.sessionId;
        if (own && e.type === "user_prompt") hiddenTurn = isHandoffPrompt(e.text);
        // The observer's result lands after the turn end, so it writes the loops too: a
        // session's last turn would otherwise never save them (unchanged text writes nothing).
        if (own && (e.type === "turn_end" || e.type === "observer_result")) loopsDue = true;
        if (own && (e.type === "session_ready" || (e.type === "turn_end" && !hiddenTurn)))
          refresh = true;
        if (own && e.type === "turn_end" && !hiddenTurn) measureDue = true;
      }
      if (refresh) limits.refresh();
      // After the listener: the controller turns ready only once the turn's end is appended.
      if (measureDue) {
        queueMicrotask(() => {
          const tabId = tabOfLog(sessions, log);
          if (tabId !== undefined) context.request(tabId);
        });
      }
      if (reading) {
        const m = metaOf();
        const model = reading.model ?? m?.context?.model;
        const next = {
          used: reading.used,
          size: reading.size,
          ...(model === undefined ? {} : { model }),
        };
        const old = m?.context;
        const same = old?.used === next.used && old.size === next.size && old.model === next.model;
        if (m && !same) {
          m.context = next;
          readingUnsaved = true;
        }
      }
      const sidAtEnd = controller.sessionId;
      if (loopsDue && opts.projectRoot !== undefined && sidAtEnd !== undefined) {
        const warning = saveLoops(opts.projectRoot, log, sidAtEnd, now());
        if (warning) opts.onWarn?.(warning);
      }
      // A prompt gives the session history (it joins the run) and moves the run's updatedAt.
      // The user's own prompt marks the tab in use; a hidden draft request is Rig's, not theirs.
      if (batch.some((e) => e.type === "user_prompt")) {
        if (batch.some((e) => e.type === "user_prompt" && !isHandoffPrompt(e.text))) {
          const m = metaOf();
          if (m) m.lastActiveAt = now();
        }
        readingUnsaved = false;
        record.sync();
      } else if (batch.some((e) => e.type === "config_options") || (readingUnsaved && turnEnded)) {
        // A picked model and the context reading have to survive /reload.
        readingUnsaved = false;
        record.sync();
      }
      const sid = controller.sessionId;
      if (sid === undefined) return;
      for (const event of batch) {
        if (finish.state.sessionId !== sid) finish.state = initialFinish(sid);
        const out = detectFinish(finish.state, event);
        finish.state = out.state;
        // After the listener: appending from inside it would reorder the log's batches.
        if (out.finished) queueMicrotask(() => freshStarts.onFinished(log));
      }
    }),
  };
  return finish;
}
