/**
 * A llama-server stand-in for unit tests (Bun.serve on a random port): scripted chat replies,
 * `/models` statuses, `/health`, error-status and hang modes, a configured key (401 without it; like
 * the real server, `/health` answers without it), and a record of every request. Listens on
 * 127.0.0.1 as llama-server does.
 */

export interface RecordedRequest {
  path: string;
  method: string;
  /** The `Authorization` header as sent, if any. */
  auth: string | null;
  /** The JSON body's `model` (POST only). */
  model?: string;
  body?: unknown;
}

export interface FakeLlamaServer {
  baseUrl: string;
  requests: RecordedRequest[];
  /** Replies handed out in order to chat requests; the last one repeats. */
  replies: string[];
  /** `/models` entries: id → `status.value`. */
  models: Record<string, string>;
  /** When set, every authorised request answers with this status and a `{ error: { message } }` body. */
  failWith?: { status: number; message: string };
  /** When true, requests never answer (for timeout tests). */
  hang: boolean;
  /** Replaces the chat reply body wholesale (for malformed replies). */
  rawChatBody?: unknown;
  /** Replaces the `/models` body wholesale. */
  rawModelsBody?: unknown;
  stop(): void;
}

export function fakeLlamaServer(opts: { key?: string; port?: number } = {}): FakeLlamaServer {
  const requests: RecordedRequest[] = [];
  let chats = 0;
  const state: FakeLlamaServer = {
    baseUrl: "",
    requests,
    replies: ["{}"],
    models: {},
    hang: false,
    stop: () => server.stop(true),
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: opts.port ?? 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      const body = req.method === "POST" ? await req.json().catch(() => undefined) : undefined;
      const auth = req.headers.get("authorization");
      requests.push({
        path,
        method: req.method,
        auth,
        model: (body as { model?: string } | undefined)?.model,
        body,
      });
      if (state.hang) return new Promise<Response>(() => {});
      if (path === "/health") return Response.json({ status: "ok" });
      if (opts.key !== undefined && auth !== `Bearer ${opts.key}`)
        return Response.json({ error: { message: "Invalid API Key" } }, { status: 401 });
      if (state.failWith)
        return Response.json(
          { error: { message: state.failWith.message } },
          { status: state.failWith.status },
        );
      if (path === "/models")
        return Response.json(
          state.rawModelsBody ?? {
            data: Object.entries(state.models).map(([id, value]) => ({ id, status: { value } })),
          },
        );
      if (path === "/v1/chat/completions") {
        if (state.rawChatBody !== undefined) return Response.json(state.rawChatBody);
        const content = state.replies[Math.min(chats++, state.replies.length - 1)];
        return Response.json({ choices: [{ message: { role: "assistant", content } }] });
      }
      return Response.json({ error: { message: "not found" } }, { status: 404 });
    },
  });
  state.baseUrl = `http://127.0.0.1:${server.port}`;
  return state;
}
