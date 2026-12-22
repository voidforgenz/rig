/**
 * One tab's session: owns its adapter link (one process per session), turns the
 * user's actions into ACP requests, and appends everything to the tab's EventLog, including the
 * failures it shows.
 */

import { RequestError } from "@agentclientprotocol/sdk/unstable";
import {
  sessionRequestMeta,
  translateConfigOptionsResponse,
  translatePromptResult,
  translateSessionList,
  translateSessionSetup,
} from "../acp/claude-meta.ts";
import { type AdapterLink, connector, type InboundSink, initialize } from "../acp/client.ts";
import type { ExitInfo } from "../acp/process.ts";
import { promptIdMeta, STEER_METHOD, TAKE_BACK_METHOD } from "../acp/prompt-control.ts";
import { replayedAttachment } from "../attach/load.ts";
import { createAttachmentStore } from "../attach/store.ts";
import { ASSUMPTION_INSTRUCTION } from "../state/assumptions.ts";
import type { FailureKind, RigEventBody } from "../state/events.ts";
import type { QuestionAnswer } from "../state/question-form.ts";
import { REACTION_INSTRUCTION } from "../state/reactions.ts";
import { STAGE_INSTRUCTION } from "../state/stages.ts";
import { OUTCOME_INSTRUCTION } from "../state/your-move.ts";
import { createOpenPrompts, joined, promptBlocks } from "./open-prompts.ts";
import type {
  ControllerOptions,
  ControllerStatus,
  Outgoing,
  SessionController,
  StartOptions,
} from "./types.ts";

export type { ControllerOptions, SessionController, StartOptions };

export const FAILURE_COPY = {
  startFailed: (reason: string) => `Couldn't start Claude Code adapter: ${reason}.`,
  loginRequired: "Claude login needed. Run `claude` once, then press r.",
  adapterStopped: "Adapter stopped.",
  resumeFailed: "Couldn't resume that session, so a fresh one was started.",
} as const;

const AUTH_REQUIRED_CODE = RequestError.authRequired().code;
const STDERR_DETAIL_LINES = 20;

export function createSessionController(opts: ControllerOptions): SessionController {
  /** Asks the agent to state its assumptions and lead with the outcome, then any extra text. */
  const setupMeta = () =>
    sessionRequestMeta(
      [
        ASSUMPTION_INSTRUCTION,
        OUTCOME_INSTRUCTION,
        STAGE_INSTRUCTION,
        REACTION_INSTRUCTION,
        opts.systemAppend?.(),
      ]
        .filter(Boolean)
        .join("\n\n"),
      opts.pluginDirs?.(),
    );
  const { log, launch, cwd } = opts;
  const cancelTimeoutMs = opts.cancelTimeoutMs ?? 1000;

  let status: ControllerStatus = "idle";
  let sessionId: string | undefined;
  let link: AdapterLink | undefined;
  let lastStart: StartOptions = {};
  let hasHistory = false;
  let lastPrompt: Outgoing | undefined;
  /** The prompt to send again once a hung turn's session is back. */
  let hungPrompt: Outgoing | undefined;
  let loginReported = false;
  let inFlight = 0;
  let shutdownPromise: Promise<void> | undefined;
  const closing = new AbortController();
  const turns = new Set<Promise<void>>();
  /** Prompts sent while the session starts; flushed in order once it is ready. */
  let queue: Array<Outgoing & { seq: number; done: () => void }> = [];
  const attachments = createAttachmentStore();
  const open = createOpenPrompts();
  const pendingPermissions = new Map<
    string,
    { options: string[]; settle: (optionId?: string) => void }
  >();
  const pendingQuestions = new Map<string, (answer: QuestionAnswer) => void>();

  let model: string | undefined;
  const append = (bodies: RigEventBody[]) => {
    for (const b of bodies) {
      if (b.type !== "session_ready" && b.type !== "config_options") continue;
      if (b.sessionId !== sessionId) continue;
      const option = b.configOptions.find((o) => o.id === "model");
      if (option) model = option.currentValue;
    }
    log.appendAll(bodies);
  };

  const fail = (
    kind: FailureKind,
    message: string,
    recovery: "retry" | "restart" | "none",
    detail?: string,
    turnGoesOn = false,
  ) => {
    const body: RigEventBody = { type: "failure", kind, message, recovery };
    if (sessionId !== undefined) body.sessionId = sessionId;
    if (detail) body.detail = detail;
    if (turnGoesOn) body.turnGoesOn = true;
    append([body]);
  };

  const reportLogin = () => {
    if (loginReported) return;
    loginReported = true;
    fail("login_required", FAILURE_COPY.loginRequired, "retry");
  };

  const cancelPending = () => {
    for (const { settle } of [...pendingPermissions.values()]) settle(undefined);
    for (const settle of [...pendingQuestions.values()]) settle({ action: "cancel" });
  };

  const sink: InboundSink = {
    events(raw) {
      const bodies = raw.map((b): RigEventBody => {
        if (b.type !== "image_chunk") return b;
        const image = attachments.put(replayedAttachment(b.mimeType, b.data));
        const logged: RigEventBody = { type: "message_image", sessionId: b.sessionId, image };
        if (b.messageId !== undefined) logged.messageId = b.messageId;
        return logged;
      });
      append(bodies);
      if (
        opts.needsClaudeLogin !== false &&
        bodies.some((b) => b.type === "auth_status" && b.kind === "none")
      ) {
        reportLogin();
      }
    },
    permission(request, signal) {
      append([request]);
      return new Promise((resolve) => {
        const settle = (optionId?: string) => {
          if (pendingPermissions.get(request.toolCallId)?.settle !== settle) return;
          pendingPermissions.delete(request.toolCallId);
          const outcome: RigEventBody = {
            type: "permission_outcome",
            sessionId: request.sessionId,
            toolCallId: request.toolCallId,
          };
          if (optionId !== undefined) outcome.optionId = optionId;
          append([outcome]);
          resolve(optionId);
        };
        pendingPermissions.set(request.toolCallId, {
          options: request.options.map((o) => o.optionId),
          settle,
        });
        if (opts.cancelAsks) return settle(undefined);
        signal.addEventListener("abort", () => settle(undefined), { once: true });
      });
    },
    question(request, signal) {
      append([request]);
      return new Promise((resolve) => {
        const settle = (answer: QuestionAnswer) => {
          if (pendingQuestions.get(request.toolCallId) !== settle) return;
          pendingQuestions.delete(request.toolCallId);
          append([
            {
              type: "question_answer",
              sessionId: request.sessionId,
              toolCallId: request.toolCallId,
              action: answer.action,
            },
          ]);
          resolve(answer);
        };
        pendingQuestions.set(request.toolCallId, settle);
        if (opts.cancelAsks) return settle({ action: "cancel" });
        signal.addEventListener("abort", () => settle({ action: "cancel" }), { once: true });
      });
    },
  };

  const stderrDetail = (current: AdapterLink, prefix?: string) =>
    [prefix, ...current.stderrTail().slice(-STDERR_DETAIL_LINES)].filter(Boolean).join("\n");

  const startFailed = async (current: AdapterLink, error: unknown) => {
    let reason = errorMessage(error);
    if (current.closed.aborted) {
      const exit = await Promise.race([current.exited, Bun.sleep(2000).then(() => undefined)]);
      if (exit) reason = describeExit(exit);
    }
    status = "failed";
    fail("start_failed", FAILURE_COPY.startFailed(reason), "retry", stderrDetail(current));
    await current.terminate();
  };

  const loginFailed = async (current: AdapterLink) => {
    status = "failed";
    reportLogin();
    cancelPending();
    await current.terminate();
  };

  const onExit = (current: AdapterLink, exit: ExitInfo) => {
    // Start-up failures and deliberate shutdowns are reported by their own paths.
    if (link !== current || shutdownPromise || (status !== "ready" && status !== "running")) return;
    status = "stopped";
    cancelPending();
    fail(
      "adapter_stopped",
      FAILURE_COPY.adapterStopped,
      "restart",
      stderrDetail(current, describeExit(exit)),
    );
  };

  /**
   * Switches the session to `want`; a model that isn't offered, or a refusal, only warns. An
   * adapter that died meanwhile is a failed start, so that error is passed on.
   */
  const applyModel = async (
    current: AdapterLink,
    sid: string,
    setup: RigEventBody[],
    want: string | undefined,
  ) => {
    const ready = setup.find((e) => e.type === "session_ready");
    const option =
      ready?.type === "session_ready" && ready.configOptions.find((o) => o.id === "model");
    if (want === undefined || !option || option.currentValue === want) return;
    if (!option.options.some((choice) => choice.value === want)) {
      opts.onWarn?.(`model "${want}" is not offered here; staying on ${option.currentValue}`);
      return;
    }
    try {
      const response = await current.agent.request("session/set_config_option", {
        sessionId: sid,
        configId: "model",
        value: want,
      });
      append(translateConfigOptionsResponse(sid, response));
    } catch (error) {
      if (current.closed.aborted) throw error;
      opts.onWarn?.(`model "${want}" could not be set: ${errorMessage(error)}`);
    }
  };

  /** The current start, so a request made while it runs can wait for it. */
  let starting: Promise<void> | undefined;
  const start = (options: StartOptions = {}) => {
    starting = begin(options);
    return starting;
  };

  const begin = async (options: StartOptions) => {
    if (shutdownPromise) return;
    status = "starting"; // before terminate(), so a live adapter's exit isn't reported as a crash
    await link?.terminate();
    // Asked for, else the model this controller ran (a relaunch), else claude.model.
    const want = options.model ?? model ?? opts.defaultModel;
    lastStart = options;
    hasHistory = false;
    // Only a local tab's preflight waits (for the model server); a plain start must not gain a tick.
    const checked = opts.preflight?.(closing.signal);
    const problem = checked instanceof Promise ? await checked : checked;
    if (shutdownPromise) return;
    if (problem) {
      status = "failed";
      fail("start_failed", problem, "retry");
      return;
    }
    status = "starting";
    loginReported = false;
    const current = launch(connector(sink));
    link = current;
    void current.exited.then((exit) => onExit(current, exit));

    try {
      await initialize(current.agent);
    } catch (error) {
      return startFailed(current, error);
    }

    if (options.resumeSessionId) {
      sessionId = options.resumeSessionId;
      try {
        const response = await current.agent.request("session/load", {
          sessionId,
          cwd,
          mcpServers: [],
          ...setupMeta(),
        });
        const setup = translateSessionSetup(sessionId, response);
        append(setup);
        await applyModel(current, sessionId, setup, want);
        append(opts.restore?.(sessionId) ?? []);
        hasHistory = true;
        status = "ready";
        flush();
        return;
      } catch (error) {
        if (isAuthRequired(error)) return loginFailed(current);
        if (current.closed.aborted) return startFailed(current, error);
        sessionId = undefined;
        fail("resume_failed", FAILURE_COPY.resumeFailed, "none", errorMessage(error));
      }
    }

    try {
      const response = await current.agent.request("session/new", {
        cwd,
        mcpServers: [],
        ...setupMeta(),
      });
      sessionId = response.sessionId;
      const setup = translateSessionSetup(sessionId, response);
      append(setup);
      await applyModel(current, sessionId, setup, want);
      status = "ready";
      flush();
    } catch (error) {
      if (isAuthRequired(error)) return loginFailed(current);
      return startFailed(current, error);
    }
  };

  const requireLive = (action: string): { current: AdapterLink; sid: string } => {
    if ((status !== "ready" && status !== "running") || !link || !sessionId) {
      throw new Error(`cannot ${action} while the session is ${status}`);
    }
    return { current: link, sid: sessionId };
  };

  /** Logs a prompt as sent; returns its row's key. */
  const logPrompt = (sid: string, { text, images }: Outgoing, queuedSeq?: number) => {
    lastPrompt = { text, images };
    hasHistory = true;
    const body: RigEventBody = { type: "user_prompt", sessionId: sid, text };
    if (queuedSeq !== undefined) body.queuedSeq = queuedSeq;
    if (images.length > 0) body.images = images.map((a) => attachments.put(a));
    const { seq } = log.append(body);
    return `e${queuedSeq ?? seq}`;
  };

  const send = async (prompt: Outgoing, queuedSeq?: number) => {
    const { sid } = requireLive("prompt");
    await deliver(prompt, logPrompt(sid, prompt, queuedSeq));
  };

  const deliver = async (prompt: Outgoing, key: string) => {
    const { current, sid } = requireLive("prompt");
    inFlight++;
    status = "running";
    const turn = (async () => {
      try {
        open.add(key, prompt);
        const response = await current.agent.request("session/prompt", {
          sessionId: sid,
          prompt: promptBlocks(prompt),
          ...promptIdMeta(key),
        });
        const [ended] = translatePromptResult(sid, response);
        // A prompt taken back ends "cancelled", but nothing was stopped.
        const taken = await open.wasTaken(key);
        if (inFlight > 1) {
          if (!taken && ended) {
            append([ended.type === "turn_end" ? { ...ended, type: "prompt_end" } : ended]);
          }
        } else if (taken) append([{ type: "turn_end", sessionId: sid, stopReason: "end_turn" }]);
        else if (ended) append([ended]);
      } catch (error) {
        cancelPending();
        if (current.closed.aborted || link !== current) return; // reported as adapter_stopped
        if (isAuthRequired(error)) return loginFailed(current);
        fail("turn_failed", errorMessage(error), "none", undefined, inFlight > 1);
      } finally {
        open.done(key);
        inFlight--;
        if (status === "running" && inFlight === 0) status = "ready";
      }
    })();
    turns.add(turn);
    await turn;
    turns.delete(turn);
  };

  const takeBack = async (key: string): Promise<Outgoing | undefined> => {
    const waiting = queue.findIndex((q) => `e${q.seq}` === key);
    if (waiting !== -1) {
      const [q] = queue.splice(waiting, 1);
      append([{ type: "prompt_withdrawn", key }]);
      q?.done();
      return q && { text: q.text, images: q.images };
    }
    const { current, sid } = requireLive("take back a message");
    const prompt = await open.take(key, async () => {
      const params = { sessionId: sid, id: key };
      const reply = await current.agent.request(TAKE_BACK_METHOD, params);
      return (reply as { taken?: unknown }).taken === true;
    });
    if (prompt) append([{ type: "prompt_withdrawn", sessionId: sid, key }]);
    return prompt;
  };

  const sendNow = async (
    keys: readonly string[],
    extra: Outgoing,
  ): Promise<Outgoing | undefined> => {
    const { current, sid } = requireLive("send now");
    const parts: Outgoing[] = [];
    for (const key of keys) {
      const prompt = await takeBack(key);
      if (prompt) parts.push(prompt);
    }
    const all = joined([...parts, extra]);
    if (!all) return undefined;
    let key: string | undefined;
    try {
      requireLive("send now");
      key = logPrompt(sid, all);
      const reply = await current.agent.request(STEER_METHOD, {
        sessionId: sid,
        prompt: promptBlocks(all),
        _meta: { steering: { idleBehavior: "promptRequired" } },
      });
      // The turn ended first: it goes as a prompt of its own.
      if ((reply as { outcome?: unknown }).outcome === "promptRequired") void deliver(all, key);
      return undefined;
    } catch (error) {
      if (key !== undefined) append([{ type: "prompt_withdrawn", sessionId: sid, key }]);
      opts.onWarn?.(`send now failed: ${errorMessage(error)}`);
      return all;
    }
  };

  /** The adapter queues prompts itself (`promptQueueing`), so all go out at once, in order. */
  function flush() {
    const waiting = queue;
    queue = [];
    for (const q of waiting) void send(q, q.seq).finally(q.done);
  }

  const cancel = async () => {
    const current = link;
    const sid = sessionId;
    if (current && sid && inFlight > 0 && !current.closed.aborted) {
      await current.agent.notify("session/cancel", { sessionId: sid }).catch(() => {});
    }
    // ACP: after cancelling, the client answers every pending request "cancelled".
    cancelPending();
  };

  return {
    get status() {
      return status;
    },
    get sessionId() {
      return sessionId;
    },
    get model() {
      return model;
    },
    get resumable() {
      return hasHistory;
    },

    attachments,

    start,

    async relaunch() {
      if (sessionId) append([{ type: "session_reset", sessionId, reason: "restart" }]);
      if (sessionId && hasHistory) {
        await start({ resumeSessionId: sessionId });
      } else {
        await start(lastStart);
      }
      if (hungPrompt !== undefined && status === "ready") {
        const again = hungPrompt;
        hungPrompt = undefined;
        void send(again);
      }
    },

    async abortHungTurn(message) {
      if (status !== "running" || !link) return;
      hungPrompt = lastPrompt;
      status = "failed"; // before terminate(), so the exit isn't reported as a crash
      fail("local_no_progress", message, "retry");
      cancelPending();
      await link.terminate();
    },

    prompt(text, images = []) {
      if (status !== "idle" && status !== "starting") return send({ text, images });
      // Before the session is ready: queue it. A failed start keeps the
      // queue; the retry sends it.
      const body: RigEventBody = { type: "prompt_queued", text };
      if (images.length > 0) body.images = images.map((a) => attachments.put(a));
      const { seq } = log.append(body);
      return new Promise<void>((done) => queue.push({ text, images, seq, done }));
    },

    takeBack,
    sendNow,
    cancel,

    respondPermission(toolCallId, optionId) {
      const pending = pendingPermissions.get(toolCallId);
      if (!pending) return;
      if (!pending.options.includes(optionId)) {
        throw new Error(`option ${optionId} was not offered for ${toolCallId}`);
      }
      pending.settle(optionId);
    },

    answerQuestion(toolCallId, answer) {
      pendingQuestions.get(toolCallId)?.(answer);
    },

    async setConfigOption(configId, value) {
      const { current, sid } = requireLive("change settings");
      const response = await current.agent.request("session/set_config_option", {
        sessionId: sid,
        configId,
        value,
      });
      append(translateConfigOptionsResponse(sid, response));
    },

    async listSessions() {
      // The resume picker can open while the tab's session starts; wait for it rather than fail.
      if (status === "idle" || status === "starting") await starting;
      const { current } = requireLive("list sessions");
      return translateSessionList(await current.agent.request("session/list", { cwd }));
    },

    shutdown() {
      shutdownPromise ??= (async () => {
        closing.abort();
        const current = link;
        if (current && inFlight > 0) {
          await cancel();
          await Promise.race([Promise.allSettled([...turns]), Bun.sleep(cancelTimeoutMs)]);
        }
        cancelPending();
        for (const q of queue) q.done();
        queue = [];
        await current?.terminate();
        status = "shut_down";
      })();
      return shutdownPromise;
    },
  };
}

function isAuthRequired(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === AUTH_REQUIRED_CODE;
}

/** A request error's details when it has them, else its message. */
export function errorMessage(error: unknown): string {
  if (error instanceof RequestError) {
    const details = (error.data as { details?: unknown } | undefined)?.details;
    return typeof details === "string" && details ? details : error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

function describeExit(exit: ExitInfo): string {
  if (exit.error) return exit.error;
  return exit.signal ? `killed by ${exit.signal}` : `exit code ${exit.code}`;
}
