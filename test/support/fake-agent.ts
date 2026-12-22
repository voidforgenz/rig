/**
 * In-process fake ACP agent, built with the SDK's agent side and connected to Rig's
 * client without a transport. It replays recorded fixtures or scripted steps, and can pause,
 * fail requests, or crash mid-turn.
 */
import {
  type AgentConnection,
  type AgentContext,
  type AnyMessage,
  agent,
  type ClientConnection,
  type RequestError,
  type Stream,
} from "@agentclientprotocol/sdk/unstable";
import type { AdapterLink, Connect, Launch } from "../../src/acp/client.ts";
import type { ExitInfo } from "../../src/acp/process.ts";
import { STEER_METHOD, TAKE_BACK_METHOD } from "../../src/acp/prompt-control.ts";
import { type FixtureName, loadFixture } from "./fixtures.ts";

export type Step =
  | { kind: "update"; data: unknown }
  | { kind: "permission"; data: unknown }
  | { kind: "elicitation"; data: unknown }
  | { kind: "notify"; method: string; params: unknown }
  /** Waits until release() or a cancel. */
  | { kind: "pause" }
  /** Takes this long, for the demo's pace, or until a message is sent now; tests use `pause`. */
  | { kind: "wait"; ms: number }
  | { kind: "crash" };

export interface Turn {
  steps: Step[];
  result?: unknown;
  error?: RequestError;
}

export interface FakeScript {
  initialize?: { response?: unknown; error?: RequestError };
  /** `steps` run inside the session/new handler, before it answers. */
  newSession?: { response?: unknown; error?: RequestError; steps?: Step[] };
  loadSession?: { response?: unknown; replay?: Step[]; error?: RequestError };
  listSessions?: { response?: unknown };
  /** `steps` run inside the session/fork handler, before it answers with a new `fake-fork-<n>` id. */
  forkSession?: { error?: RequestError; steps?: Step[] };
  /** `steps` run inside the session/delete handler, before it answers. */
  deleteSession?: { error?: RequestError; steps?: Step[] };
  turns?: Turn[];
  /** Answers a prompt by its session and text; undefined leaves it to `turns`. */
  answer?(sessionId: string, text: string): Turn | undefined;
  /** The "process" dies while it handles session/set_config_option. */
  exitOnConfig?: ExitInfo;
  /** The "process" dies as soon as it is launched. */
  exitOnLaunch?: ExitInfo;
  /**
   * Prompts overlap the way the real adapter handles them. Each is sent back when it is read. One
   * sent while a turn runs is read before the next step: the earlier request ends there with
   * `end_turn`, and the steps go on under the new one. One too late for that gets its own turn.
   * One not read yet can be taken back, and one sent now is read at once, under the same request.
   */
  folds?: boolean;
  /** Sending a message now fails. */
  steerError?: RequestError;
  /** Steps to play once such a prompt is read (`folds`), by its text. */
  onFold?(sessionId: string, text: string): Step[];
  /** A paused turn stays paused when cancelled (an adapter that ignores cancel). */
  ignoreCancel?: boolean;
}

export const FAKE_SESSION = "fake-session";

/** What the adapter sends when Claude Code reads a prompt (claude-agent-acp 0.116.0). */
export const promptEcho = (sessionId: string, content: unknown) => ({
  sessionId,
  message: {
    type: "user",
    message: { role: "user", content },
    parent_tool_use_id: null,
    session_id: sessionId,
    isReplay: true,
    origin: { kind: "human" },
  },
});

interface OpenPrompt {
  sessionId: string;
  content: unknown;
  text: string;
  id?: string | undefined;
  /** Sent now: part of the running request, so it has no answer of its own. */
  steered?: true;
  resolve(result: unknown): void;
  reject(error: unknown): void;
}

/** A `/context` reply as the adapter sends it, trimmed like the context-reply fixture. */
export const CONTEXT_REPLY = [
  "## Context Usage",
  "",
  "**Model:** claude-opus-5-5  ",
  "**Tokens:** 66k / 1m (7%)",
  "",
  "### Estimated usage by category",
  "",
  "| Category | Tokens | Percentage |",
  "|----------|--------|------------|",
  "| System prompt | 2.5k | 0.3% |",
  "| System tools | 12.9k | 1.3% |",
  "| MCP tools | 8.1k | 0.8% |",
  "| MCP server instructions | 2k | 0.2% |",
  "| MCP tools (deferred) | 191.8k | 19.2% |",
  "| Custom agents | 1.1k | 0.1% |",
  "| Memory files | 4.1k | 0.4% |",
  "| Skills | 9.9k | 1.0% |",
  "| Messages | 25.3k | 2.5% |",
  "| Free space | 901k | 90.1% |",
  "| Autocompact buffer | 33k | 3.3% |",
].join("\n");

/** The `/context` turn on `sessionId`: the report arrives twice, under two message ids. */
export function contextTurn(sessionId: string, text = CONTEXT_REPLY): Turn {
  return {
    steps: ["context-live", "context-load"].map((messageId) => ({
      kind: "update" as const,
      data: {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          messageId,
          content: { type: "text", text },
        },
      },
    })),
  };
}

export class FakeAgent {
  readonly initializeParams: unknown[] = [];
  readonly newParams: unknown[] = [];
  readonly loadParams: unknown[] = [];
  readonly prompts: unknown[] = [];
  readonly cancels: unknown[] = [];
  readonly steers: unknown[] = [];
  readonly configRequests: unknown[] = [];
  readonly listParams: unknown[] = [];
  readonly forkParams: unknown[] = [];
  readonly deleteParams: unknown[] = [];
  readonly closeParams: unknown[] = [];
  /** session/fork, session/close and session/delete as `<method>:<sessionId>`, in arrival order. */
  readonly sessionCalls: string[] = [];
  readonly permissionResponses: unknown[] = [];
  readonly elicitationResponses: unknown[] = [];
  launches = 0;
  terminations = 0;
  stderr: string[] = ["fake adapter log line"];

  private turnIndex = 0;
  private cancelled = false;
  private releasePause: (() => void) | undefined;
  /** With `folds`: the request the running steps answer, and those not read yet. */
  private owner: OpenPrompt | undefined;
  private unread: OpenPrompt[] = [];
  private connection: ClientConnection | undefined;
  private agentConnection: AgentConnection | undefined;
  private exitInfo: ExitInfo | undefined;

  constructor(readonly script: FakeScript = {}) {}

  readonly launch: Launch = (connect: Connect): AdapterLink => {
    this.launches++;
    this.exitInfo = undefined;
    const [clientSide, agentSide] = memoryStreamPair();
    this.agentConnection = this.buildApp().connect(agentSide);
    const connection = connect(clientSide);
    this.connection = connection;
    const exited = connection.closed.then(() => this.exitInfo ?? { code: 0, signal: null });
    if (this.script.exitOnLaunch) this.die(this.script.exitOnLaunch);
    return {
      agent: connection.agent,
      closed: connection.signal,
      exited,
      stderrTail: () => this.stderr.slice(),
      terminate: async () => {
        this.terminations++;
        this.exitInfo ??= { code: null, signal: "SIGTERM" };
        connection.close();
        this.agentConnection?.close();
        await connection.closed;
      },
    };
  };

  /** Continue a turn that is waiting at a `pause` step. */
  release(): void {
    this.releasePause?.();
  }

  /** The adapter process dies. */
  crash(exit: ExitInfo = { code: 1, signal: null }): void {
    this.die(exit);
  }

  private die(exit: ExitInfo): void {
    this.exitInfo = exit;
    this.releasePause?.();
    this.connection?.close(new Error("fake adapter exited"));
    this.agentConnection?.close();
  }

  private buildApp() {
    const s = this.script;
    return agent({ name: "fake-agent" })
      .onRequest("initialize", ({ params }) => {
        this.initializeParams.push(params);
        if (s.initialize?.error) throw s.initialize.error;
        return (s.initialize?.response ?? {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true },
        }) as never;
      })
      .onRequest("session/new", async ({ params, client }) => {
        this.newParams.push(params);
        for (const step of s.newSession?.steps ?? []) await this.run(step, client);
        if (s.newSession?.error) throw s.newSession.error;
        return (s.newSession?.response ?? { sessionId: FAKE_SESSION, configOptions: [] }) as never;
      })
      .onRequest("session/load", async ({ params, client }) => {
        this.loadParams.push(params);
        if (s.loadSession?.error) throw s.loadSession.error;
        for (const step of s.loadSession?.replay ?? []) await this.run(step, client);
        return (s.loadSession?.response ?? {}) as never;
      })
      .onRequest("session/list", ({ params }) => {
        this.listParams.push(params);
        return (s.listSessions?.response ?? { sessions: [] }) as never;
      })
      .onRequest("session/fork", async ({ params, client }) => {
        this.forkParams.push(params);
        for (const step of s.forkSession?.steps ?? []) await this.run(step, client);
        if (s.forkSession?.error) throw s.forkSession.error;
        const sessionId = `fake-fork-${this.forkParams.length}`;
        this.sessionCalls.push(`fork:${sessionId}`);
        return { sessionId } as never;
      })
      .onRequest("session/close", ({ params }) => {
        this.closeParams.push(params);
        this.sessionCalls.push(`close:${(params as { sessionId: string }).sessionId}`);
        // Like the adapter's teardown: a turn still running on the session ends cancelled.
        this.cancelled = true;
        this.releasePause?.();
        return {} as never;
      })
      .onRequest("session/delete", async ({ params, client }) => {
        this.deleteParams.push(params);
        this.sessionCalls.push(`delete:${(params as { sessionId: string }).sessionId}`);
        for (const step of s.deleteSession?.steps ?? []) await this.run(step, client);
        // Like the adapter's teardown: a turn still running on the session ends cancelled.
        this.cancelled = true;
        this.releasePause?.();
        if (s.deleteSession?.error) throw s.deleteSession.error;
        return {} as never;
      })
      .onRequest("session/set_config_option", ({ params }) => {
        this.configRequests.push(params);
        if (s.exitOnConfig) this.die(s.exitOnConfig);
        const p = params as { configId: string; value: unknown };
        return {
          configOptions: [
            {
              id: p.configId,
              name: p.configId,
              type: "select",
              currentValue: String(p.value),
              options: [],
            },
          ],
        } as never;
      })
      .onRequest("session/prompt", async ({ params, client }) => {
        this.prompts.push(params);
        const asked = params as {
          sessionId: string;
          prompt: { text?: string }[];
          _meta?: { rig?: { id?: string } };
        };
        const text = asked.prompt.map((block) => block.text ?? "").join("");
        if (s.folds) {
          return new Promise((resolve, reject) => {
            const { sessionId, prompt: content } = asked;
            const id = asked._meta?.rig?.id;
            this.unread.push({ sessionId, content, text, id, resolve, reject });
            if (!this.owner) void this.playFolding(client);
          }) as never;
        }
        const turn = s.answer?.(asked.sessionId, text) ??
          s.turns?.[this.turnIndex++] ?? { steps: [] };
        this.cancelled = false;
        for (const step of turn.steps) {
          if (this.cancelled) break;
          await this.run(step, client);
        }
        if (this.cancelled) return { stopReason: "cancelled" };
        if (turn.error) throw turn.error;
        return (turn.result ?? { stopReason: "end_turn" }) as never;
      })
      .onRequest(
        TAKE_BACK_METHOD,
        (params: unknown) => params as { id: string },
        ({ params }) => {
          const at = this.unread.findIndex((open) => open.id === params.id);
          if (at === -1) return { taken: false };
          this.unread.splice(at, 1)[0]?.resolve({ stopReason: "cancelled" });
          return { taken: true };
        },
      )
      .onRequest(
        STEER_METHOD,
        (params: unknown) => params as { sessionId: string; prompt: { text?: string }[] },
        ({ params }) => {
          this.steers.push(params);
          if (s.steerError) throw s.steerError;
          if (!this.owner) return { outcome: "promptRequired", reason: "noRunningTurn" };
          const { sessionId, prompt: content } = params;
          const text = content.map((block) => block.text ?? "").join("");
          const none = () => {};
          this.unread.push({
            sessionId,
            content,
            text,
            steered: true,
            resolve: none,
            reject: none,
          });
          this.releasePause?.();
          return { outcome: "injected" };
        },
      )
      .onNotification("session/cancel", ({ params }) => {
        this.cancels.push(params);
        if (s.ignoreCancel) return;
        this.cancelled = true;
        this.releasePause?.();
      });
  }

  /** Runs turns until every open prompt is answered (`folds`). */
  private async playFolding(client: AgentContext): Promise<void> {
    const read = async (next: OpenPrompt) => {
      if (!next.steered) this.owner = next;
      await client.notify("_claude/sdkMessage", promptEcho(next.sessionId, next.content));
    };
    const fold = async (late: OpenPrompt) => {
      const earlier = this.owner;
      await read(late);
      if (!late.steered) earlier?.resolve({ stopReason: "end_turn" });
      const extra = this.script.onFold?.(late.sessionId, late.text) ?? [];
      for (const reply of extra) await this.run(reply, client);
    };
    for (let next = this.unread.shift(); next; next = this.unread.shift()) {
      this.cancelled = false;
      await read(next);
      const turn = this.script.answer?.(next.sessionId, next.text) ??
        this.script.turns?.[this.turnIndex++] ?? { steps: [] };
      for (const step of turn.steps) {
        for (let late = this.unread.shift(); late; late = this.unread.shift()) {
          await fold(late);
        }
        await this.run(step, client);
        if (this.cancelled) break;
      }
      for (const late of this.cancelled ? [] : this.unread.filter((open) => open.steered)) {
        this.unread.splice(this.unread.indexOf(late), 1);
        await fold(late);
      }
      const owner = this.owner;
      if (this.cancelled) {
        for (const open of this.unread.splice(0)) open.resolve({ stopReason: "cancelled" });
        owner?.resolve({ stopReason: "cancelled" });
      } else if (turn.error) owner?.reject(turn.error);
      else owner?.resolve(turn.result ?? { stopReason: "end_turn" });
    }
    this.owner = undefined;
  }

  private async run(step: Step, client: AgentContext): Promise<void> {
    switch (step.kind) {
      case "update":
        await client.notify("session/update", step.data as never);
        return;
      case "notify":
        await client.notify(step.method, step.params);
        return;
      case "permission":
        this.permissionResponses.push(
          await client.request("session/request_permission", step.data as never),
        );
        return;
      case "elicitation":
        this.elicitationResponses.push(
          await client.request("elicitation/create", step.data as never),
        );
        return;
      case "pause":
        if (this.cancelled) return;
        await new Promise<void>((resolve) => {
          this.releasePause = resolve;
        });
        this.releasePause = undefined;
        return;
      case "wait":
        if (this.cancelled) return;
        await new Promise<void>((resolve) => {
          this.releasePause = resolve;
          setTimeout(resolve, step.ms);
        });
        this.releasePause = undefined;
        return;
      case "crash":
        this.crash();
        return;
    }
  }
}

/** Two in-memory streams wired back to back: what one side writes, the other reads. */
function memoryStreamPair(): [Stream, Stream] {
  const toAgent = new TransformStream<AnyMessage, AnyMessage>();
  const toClient = new TransformStream<AnyMessage, AnyMessage>();
  return [
    { readable: toClient.readable, writable: toAgent.writable },
    { readable: toAgent.readable, writable: toClient.writable },
  ];
}

/**
 * A fake that plays back a recorded session: `new` (or `load` + replay) and one turn per
 * `prompt_result`. Inbound-only records (initialize, exit, stderr, ...) shape the responses.
 */
export function fakeFromFixture(name: FixtureName, extra: Partial<FakeScript> = {}): FakeAgent {
  const records = loadFixture(name);
  const find = (kind: string) => records.find((r) => r.kind === kind)?.data;
  const isLoad = find("load") !== undefined && find("new") === undefined;

  const turns: Turn[] = [];
  let steps: Step[] = [];
  for (const { kind, data } of records) {
    const d = data as { method?: string; params?: unknown };
    if (kind === "update") steps.push({ kind: "update", data });
    else if (kind === "permission") steps.push({ kind: "permission", data });
    else if (kind === "elicitation") steps.push({ kind: "elicitation", data });
    else if (kind === "unhandled_notification")
      steps.push({ kind: "notify", method: d.method ?? "", params: d.params });
    else if (kind === "prompt_result") {
      turns.push({ steps, result: data });
      steps = [];
    }
  }

  return new FakeAgent({
    initialize: { response: find("initialize") },
    listSessions: { response: find("list") },
    ...(isLoad
      ? { loadSession: { response: find("load"), replay: steps } }
      : { newSession: { response: find("new") }, turns }),
    ...extra,
  });
}
