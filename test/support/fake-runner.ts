import { type ChatRequest, type LlamaClient, RunnerError } from "../../src/runner/client.ts";
import { DownloadError, type DownloadProgress } from "../../src/runner/download.ts";
import { alias } from "../../src/runner/model-id.ts";
import type { ModelStatus } from "../../src/runner/model-store.ts";
import type { Runner, RunnerState } from "../../src/runner/runner.ts";

export const FAKE_OBSERVER_REPLY = JSON.stringify({
  overview: "The agent is answering a short question.",
  assumptions: [],
  summaries: {},
  recap: "Answering a short question.",
  open_loops: [],
  routing_reason: "answering a question needs no code change",
  request_kind: "needs_judgement",
  mechanical_task: "",
});

/** The key the fake's `ready` state carries; tests assert it never reaches the UI or the log. */
export const FAKE_RUNNER_KEY = "fake-runner-key-0123456789abcdef";

export const READY = {
  phase: "ready",
  baseUrl: "http://127.0.0.1:1",
  key: FAKE_RUNNER_KEY,
} as const satisfies RunnerState;

/** One `ensureLocal` call: drive its progress and outcome by hand, and see whether it was aborted. */
export interface EnsureCall {
  id: string;
  /** The caller's signal fired (a closed tab, a model switch, quitting). */
  aborted: boolean;
  progress(received: number, total?: number): void;
  /** The model is ready. */
  done(): void;
  fail(message: string): void;
}

export interface FakeRunner extends Runner {
  /** Every `ensureLocal` call, in order. */
  ensures: EnsureCall[];
  /** Every chat request, in order. */
  chats: ChatRequest[];
  /** Moves the runner to a state and tells subscribers. */
  set(state: RunnerState): void;
  /** How many times `stop()` was called. */
  stops: number;
}

/**
 * A runner stand-in for observer, boot and e2e tests: drive its state by hand, and script what
 * `client().chat` answers (default: a canned observer reply). `chat` rejects while the state is
 * not `ready`, like the real client.
 */
export function fakeRunner(
  opts: {
    state?: RunnerState;
    reply?: (request: ChatRequest) => Promise<string> | string;
    /** `ensureLocal` waits for `done()` (a download in progress); by default it resolves at once. */
    holdLocal?: boolean;
    /** What `modelStatus` answers per model id; a promise lets a test delay it. */
    statuses?: Record<string, ModelStatus | Promise<ModelStatus>>;
  } = {},
): FakeRunner {
  let current: RunnerState = opts.state ?? READY;
  const listeners = new Set<(state: RunnerState) => void>();
  const chats: ChatRequest[] = [];
  const client: LlamaClient = {
    async chat(request) {
      if (current.phase !== "ready")
        throw new RunnerError("offline", "the model server is not ready");
      chats.push(request);
      return opts.reply ? opts.reply(request) : FAKE_OBSERVER_REPLY;
    },
    models: async () => [],
  };
  const ensures: EnsureCall[] = [];
  const runner: FakeRunner = {
    chats,
    ensures,
    stops: 0,
    set(state) {
      current = state;
      for (const fn of listeners) fn(state);
    },
    state: () => current,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    client: () => client,
    ensureLocal(id, onProgress?: (p: DownloadProgress) => void, signal?: AbortSignal) {
      if (!opts.holdLocal) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const call: EnsureCall = {
          id,
          aborted: false,
          progress: (received, total) => onProgress?.({ received, ...(total ? { total } : {}) }),
          done: resolve,
          fail: (message) => reject(new Error(message)),
        };
        ensures.push(call);
        const abort = () => {
          call.aborted = true;
          reject(new DownloadError("aborted", "download cancelled"));
        };
        if (signal?.aborted) abort();
        else signal?.addEventListener("abort", abort, { once: true });
      });
    },
    modelStatus: async (id) => (await opts.statuses?.[id]) ?? { downloaded: true },
    alias,
    async stop() {
      runner.stops++;
      runner.set({ phase: "stopped", reason: "stopped" });
    },
  };
  return runner;
}
