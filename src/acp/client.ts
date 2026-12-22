/**
 * ACP client side of one adapter connection. Every inbound message goes through the translator;
 * handlers take raw params (identity parsers) so claude-meta.ts is the single validation point.
 *
 * `session/update` is taken off the wire before the SDK sees it: ClientApp always runs its own
 * session-update router, which zod-parses every update and, on an unknown shape, logs to
 * console.error and drops it (sdk 2.2.0 v1/acp.js SessionUpdateRouter, core/jsonrpc.js). That would
 * hide new adapter update kinds and print over the TUI.
 *
 * Safety: Rig never answers a permission or question on its own. Anything it
 * cannot parse, and anything left pending when a turn ends, is answered "cancelled".
 */

import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type AnyMessage,
  type ClientConnection,
  type ClientContext,
  type CreateElicitationResponse,
  client,
  type InitializeResponse,
  ndJsonStream,
  PROTOCOL_VERSION,
  type RequestPermissionResponse,
  type Stream,
} from "@agentclientprotocol/sdk/unstable";
import { VERSION } from "../platform/version.ts";
import type { EventOf, RigEventBody } from "../state/events.ts";
import type { QuestionAnswer } from "../state/question-form.ts";
import {
  translateElicitation,
  translateExtNotification,
  translatePermissionRequest,
  translateSessionUpdate,
} from "./claude-meta.ts";
import { adapterCommand, adapterEnv, type ExitInfo, spawnProcess } from "./process.ts";

type Body<T extends RigEventBody["type"]> = Omit<EventOf<T>, "seq" | "at">;

export interface InboundSink {
  events(bodies: RigEventBody[]): void;
  /** Resolves with the chosen option id, or undefined for cancelled. */
  permission(request: Body<"permission_request">, signal: AbortSignal): Promise<string | undefined>;
  question(request: Body<"question">, signal: AbortSignal): Promise<QuestionAnswer>;
}

/** One live adapter: the connection plus the process (or in-process fake) behind it. */
export interface AdapterLink {
  agent: ClientContext;
  /** Aborts when the connection closes. */
  closed: AbortSignal;
  exited: Promise<ExitInfo>;
  stderrTail(): string[];
  terminate(): Promise<void>;
}

/** Opens Rig's client on a stream (real stdio, or an in-memory pair for the fake agent). */
export type Connect = (stream: Stream) => ClientConnection;

export type Launch = (connect: Connect) => AdapterLink;

export const CLIENT_CAPABILITIES = { subagents: {}, elicitation: { form: {} } };

const raw = (params: unknown) => params;

export function connector(sink: InboundSink): Connect {
  const app = createRigClient(sink);
  return (stream) =>
    app.connect(interceptUpdates(stream, (params) => sink.events(translateSessionUpdate(params))));
}

/** Removes `session/update` notifications from the inbound stream, in arrival order. */
export function interceptUpdates(stream: Stream, onUpdate: (params: unknown) => void): Stream {
  const readable = stream.readable.pipeThrough(
    new TransformStream<AnyMessage, AnyMessage>({
      transform(message, controller) {
        if ("method" in message && !("id" in message) && message.method === "session/update") {
          onUpdate(message.params);
        } else {
          controller.enqueue(message);
        }
      },
    }),
  );
  return { readable, writable: stream.writable };
}

function createRigClient(sink: InboundSink) {
  return client({ name: "rig" })
    .onNotification("*", ({ method, params }) => {
      sink.events(translateExtNotification(method, params));
    })
    .onRequest(
      "session/request_permission",
      raw,
      async ({ params, signal }): Promise<RequestPermissionResponse> => {
        const [event] = translatePermissionRequest(params);
        if (event?.type !== "permission_request") {
          sink.events(event ? [event] : []);
          return { outcome: { outcome: "cancelled" } };
        }
        const optionId = await sink.permission(event, signal);
        return optionId === undefined
          ? { outcome: { outcome: "cancelled" } }
          : { outcome: { outcome: "selected", optionId } };
      },
    )
    .onRequest(
      "elicitation/create",
      raw,
      async ({ params, signal }): Promise<CreateElicitationResponse> => {
        const [event] = translateElicitation(params);
        if (event?.type !== "question") {
          sink.events(event ? [event] : []);
          return { action: "cancel" };
        }
        return sink.question(event, signal);
      },
    );
}

export function initialize(agent: ClientContext): Promise<InitializeResponse> {
  return agent.request("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: CLIENT_CAPABILITIES,
    clientInfo: { name: "rig", version: VERSION },
  });
}

/** The real adapter: one child process per session, stdio as ndjson. */
export function launchAdapter(opts: {
  cwd: string;
  env?: Record<string, string | undefined>;
  /** Defaults to the pinned adapter; tests point it at a stand-in agent. */
  command?: { command: string; args: string[]; env?: Record<string, string> };
}): Launch {
  return (connect) => {
    const env = opts.env ?? process.env;
    const { command, args, env: own } = opts.command ?? adapterCommand();
    const proc = spawnProcess({
      command,
      args,
      cwd: opts.cwd,
      env: { ...adapterEnv(env), ...own },
      debugLogPath: debugLogPath(env),
    });
    const connection = connect(ndJsonStream(proc.stdin, proc.stdout));
    void proc.exited.then(() => connection.close());
    return {
      agent: connection.agent,
      closed: connection.signal,
      exited: proc.exited,
      stderrTail: proc.stderrTail,
      terminate: async () => {
        connection.close();
        await proc.terminate();
      },
    };
  };
}

/** Adapter stderr goes to disk only when RIG_DEBUG=1. */
function debugLogPath(env: Record<string, string | undefined>): string | undefined {
  if (env.RIG_DEBUG !== "1") return undefined;
  const dir = join(homedir(), ".rig", "logs");
  mkdirSync(dir, { recursive: true });
  return join(dir, `adapter-${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}.log`);
}
