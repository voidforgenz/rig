/**
 * Client for Rig's own llama-server: local HTTP only, so transcript text never leaves the
 * machine. Requests carry no `tools` and ask for JSON matching a schema via `response_format`.
 * Endpoints: `POST /v1/chat/completions` (OpenAI-style) and `GET /models` (router mode: id and
 * load status). Every request carries the server's key as a bearer token.
 */
import { z } from "zod";

const DEFAULT_TIMEOUT_MS = 60_000;
const MODELS_TIMEOUT_MS = 5_000;

export type RunnerErrorKind = "offline" | "http" | "timeout" | "bad_response";

export class RunnerError extends Error {
  constructor(
    readonly kind: RunnerErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "RunnerError";
  }
}

export interface ChatRequest {
  /** The model name the server routes by (a preset alias). */
  model: string;
  system: string;
  user: string;
  /** JSON schema the reply must match. */
  format: object;
  timeoutMs?: number;
}

export interface RunnerModel {
  id: string;
  /** llama-server's `status.value`: unloaded, loading, loaded, sleeping, downloading, incomplete. */
  status: string;
}

export interface LlamaClient {
  chat(request: ChatRequest): Promise<string>;
  models(): Promise<RunnerModel[]>;
}

const chatReply = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
});
const modelList = z.object({
  data: z.array(z.object({ id: z.string(), status: z.object({ value: z.string() }) })),
});

export function createLlamaClient(opts: { baseUrl: string; apiKey: string }): LlamaClient {
  const call = async (path: string, init: RequestInit, timeoutMs: number): Promise<unknown> => {
    let response: Response;
    try {
      response = await fetch(`${opts.baseUrl}${path}`, {
        ...init,
        headers: { ...init.headers, authorization: `Bearer ${opts.apiKey}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const name = (error as { name?: string } | null)?.name;
      if (name === "TimeoutError") throw new RunnerError("timeout", `no reply in ${timeoutMs} ms`);
      throw new RunnerError("offline", error instanceof Error ? error.message : String(error));
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    if (!response.ok) {
      // llama-server answers `{ error: { message } }`.
      const message = (body as { error?: { message?: unknown } } | undefined)?.error?.message;
      throw new RunnerError(
        "http",
        typeof message === "string" ? message : `HTTP ${response.status}`,
      );
    }
    return body;
  };

  return {
    async chat(request) {
      const body = await call(
        "/v1/chat/completions",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: request.model,
            messages: [
              { role: "system", content: request.system },
              { role: "user", content: request.user },
            ],
            response_format: {
              type: "json_schema",
              json_schema: { name: "observer", schema: request.format },
            },
            temperature: 0,
            chat_template_kwargs: { enable_thinking: false },
          }),
        },
        request.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      );
      const parsed = chatReply.safeParse(body);
      if (!parsed.success) throw new RunnerError("bad_response", "reply had no content");
      return parsed.data.choices[0]?.message.content ?? "";
    },
    async models() {
      const body = await call("/models", { method: "GET" }, MODELS_TIMEOUT_MS);
      const parsed = modelList.safeParse(body);
      if (!parsed.success) throw new RunnerError("bad_response", "/models: no model list");
      return parsed.data.data.map((m) => ({ id: m.id, status: m.status.value }));
    },
  };
}
