/**
 * The local runner, the one object boot uses: makes sure the pinned
 * `llama-server` is installed, downloads the observer model, then attaches to or starts the server
 * with a preset listing the observer and every configured local model whose file name is known
 * without the network (a default model, or one with a sidecar), downloaded or not: llama-server
 * accepts a preset entry whose file is missing and loads it once the file appears. Its state drives
 * the observer band: downloading with a percentage, starting, ready (the current base URL and key),
 * or stopped with a reason. Local models download on demand (`ensureLocal`); only a model the
 * preset couldn't name (no sidecar before its first download) restarts the server, on the same port
 * with the same key. Concurrent requests for one model share a single download.
 */
import { join } from "node:path";
import { type BinaryDeps, ensureBinary as installBinary } from "./binary.ts";
import { createLlamaClient, type LlamaClient, RunnerError } from "./client.ts";
import { DownloadError, type DownloadProgress } from "./download.ts";
import { alias, displayNames } from "./model-id.ts";
import { createModelStore, type ModelStatus, type ModelStore } from "./model-store.ts";
import { buildPreset, type ModelEntry } from "./presets.ts";
import { createServer, type Server, type ServerEvent } from "./server.ts";

export type RunnerState =
  | { phase: "downloading"; what: string; percent: number }
  | { phase: "starting" }
  | { phase: "ready"; baseUrl: string; key: string }
  | { phase: "stopped"; reason: string };

export interface LocalModel {
  /** `owner/repo:quant`. */
  id: string;
  /** Optional `.jinja` chat template. */
  chatTemplate?: string;
}

export interface RunnerDeps {
  ensureBinary?: (home: string, deps: BinaryDeps) => Promise<string>;
  store?: ModelStore;
  server?: Server;
}

export interface RunnerOptions {
  home: string;
  /** The observer model id. */
  observer: string;
  /** Configured `local.models`. */
  locals: readonly LocalModel[];
  deps?: RunnerDeps;
}

export interface Runner {
  state(): RunnerState;
  subscribe(fn: (state: RunnerState) => void): () => void;
  /** A client that always talks to the current server; rejects as `offline` until it is ready. */
  client(): LlamaClient;
  /**
   * Resolves once the model's file is present (downloading it first) and, when the preset couldn't
   * name it before, once the server has restarted with it. Rejects with a
   * `DownloadError` of kind `aborted` when `signal` fires; the download itself stops only when every
   * caller waiting on it has cancelled, and its part file stays for next time.
   */
  ensureLocal(
    id: string,
    onProgress?: (progress: DownloadProgress) => void,
    signal?: AbortSignal,
  ): Promise<void>;
  /** Whether the model's file is on disk and its size; the size may come from the network. */
  modelStatus(id: string): Promise<ModelStatus>;
  /** The model name requests use. */
  alias(id: string): string;
  /** Stops the server and any downloads (part files are kept). */
  stop(): Promise<void>;
}

interface SharedDownload {
  promise: Promise<string>;
  listeners: Set<(progress: DownloadProgress) => void>;
  controller: AbortController;
  waiters: number;
}

const BINARY_LABEL = "llama-server";

function percentOf(p: DownloadProgress): number {
  return p.total ? Math.min(100, Math.floor((p.received / p.total) * 100)) : 0;
}

function cancelled(): DownloadError {
  return new DownloadError("aborted", "download cancelled");
}

export function createRunner(opts: RunnerOptions): Runner {
  const deps = opts.deps ?? {};
  const store = deps.store ?? createModelStore({ root: join(opts.home, "models") });
  const server = deps.server ?? createServer({ home: opts.home });
  const ensureBinary = deps.ensureBinary ?? installBinary;
  const observerName = displayNames([opts.observer]).get(opts.observer) ?? opts.observer;

  let current: RunnerState = { phase: "starting" };
  const listeners = new Set<(state: RunnerState) => void>();
  const set = (next: RunnerState) => {
    current = next;
    for (const fn of listeners) fn(next);
  };

  let stopped = false;
  const bootAbort = new AbortController();
  let binary: string | undefined;
  let observerPath: string | undefined;
  /** Local files the preset lists, by id: present or where the store will put them. */
  const listed = new Map<string, string>();
  /** Set once startup has handed a preset to the server; later preset changes restart it. */
  let serverStarted = false;
  /** The latest restart for a preset change. */
  let restarting: Promise<void> = Promise.resolve();

  server.subscribe((event: ServerEvent) => {
    if (stopped) return;
    if (event.kind === "starting") set({ phase: "starting" });
    else if (event.kind === "ready")
      set({ phase: "ready", baseUrl: event.endpoint.baseUrl, key: event.endpoint.key });
    else set({ phase: "stopped", reason: event.reason });
  });

  const progressTo = (what: string) => {
    let last = -1;
    return (p: DownloadProgress) => {
      const percent = percentOf(p);
      if (percent === last || stopped) return;
      last = percent;
      set({ phase: "downloading", what, percent });
    };
  };

  // One download per model at a time. A new download for an id waits for the previous one to
  // settle, so a cancelled download has let go of the part file before another appends to it.
  const inflight = new Map<string, SharedDownload>();
  const tails = new Map<string, Promise<unknown>>();

  const fetchModel = (
    id: string,
    onProgress?: (progress: DownloadProgress) => void,
    signal?: AbortSignal,
  ): Promise<string> => {
    if (signal?.aborted) return Promise.reject(cancelled());
    let shared = inflight.get(id);
    if (!shared) {
      const controller = new AbortController();
      const listeners = new Set<(progress: DownloadProgress) => void>();
      const previous = tails.get(id) ?? Promise.resolve();
      const promise = previous.then(() => {
        if (controller.signal.aborted) throw cancelled();
        return store.ensure(
          id,
          (p) => {
            for (const fn of listeners) fn(p);
          },
          controller.signal,
        );
      });
      const entry: SharedDownload = { promise, listeners, controller, waiters: 0 };
      shared = entry;
      inflight.set(id, entry);
      const settled = promise.then(
        () => {},
        () => {},
      );
      tails.set(id, settled);
      void settled.then(() => {
        if (inflight.get(id) === entry) inflight.delete(id);
        if (tails.get(id) === settled) tails.delete(id);
      });
    }
    const entry = shared;
    entry.waiters++;
    if (onProgress) entry.listeners.add(onProgress);
    return new Promise<string>((resolve, reject) => {
      let done = false;
      const leave = () => {
        done = true;
        entry.waiters--;
        if (onProgress) entry.listeners.delete(onProgress);
        signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        if (done) return;
        leave();
        if (entry.waiters === 0) {
          // Nobody wants it any more: cancel, and let the next caller start afresh (it resumes).
          if (inflight.get(id) === entry) inflight.delete(id);
          entry.controller.abort();
        }
        reject(cancelled());
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      entry.promise.then(
        (path) => {
          if (done) return;
          leave();
          resolve(path);
        },
        (error: unknown) => {
          if (done) return;
          leave();
          reject(error);
        },
      );
    });
  };

  const preset = (): string => {
    if (!observerPath) throw new Error("observer model missing");
    const locals: ModelEntry[] = [];
    for (const local of opts.locals) {
      const path = listed.get(local.id);
      if (path) locals.push({ id: local.id, path, chatTemplate: local.chatTemplate });
    }
    return buildPreset({ observer: { id: opts.observer, path: observerPath }, locals });
  };

  const startServer = async (): Promise<void> => {
    if (!binary || stopped) return;
    serverStarted = true;
    // A failed start is already reported through the server's stopped event.
    await server.start({ binary, presetText: preset() }).catch(() => {});
  };

  const fail = (error: unknown) => {
    if (stopped) return;
    set({ phase: "stopped", reason: error instanceof Error ? error.message : String(error) });
  };

  void (async () => {
    try {
      binary = await ensureBinary(opts.home, {
        onProgress: progressTo(BINARY_LABEL),
        signal: bootAbort.signal,
      });
      observerPath = await fetchModel(opts.observer, progressTo(observerName), bootAbort.signal);
      for (const local of opts.locals) {
        const path = await store.knownPath(local.id);
        if (path) listed.set(local.id, path);
      }
      if (stopped) return;
      set({ phase: "starting" });
      await startServer();
    } catch (error) {
      fail(error);
    }
  })();

  const live = (): LlamaClient => {
    const s = current;
    if (s.phase !== "ready") throw new RunnerError("offline", "the model server is not ready");
    return createLlamaClient({ baseUrl: s.baseUrl, apiKey: s.key });
  };

  return {
    state: () => current,

    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    client: () => ({
      chat: async (request) => live().chat(request),
      models: async () => live().models(),
    }),

    async ensureLocal(id, onProgress, signal) {
      const local = opts.locals.find((l) => l.id === id);
      if (!local) throw new Error(`${id} is not in local.models`);
      const path = await fetchModel(id, onProgress, signal);
      if (stopped) return;
      if (listed.get(id) === path) {
        // Already in the preset: the server loads it on first use. A concurrent caller may be
        // restarting the server for this very file.
        await restarting;
        return;
      }
      listed.set(id, path);
      if (serverStarted) {
        restarting = startServer();
        await restarting;
      }
    },

    alias,

    modelStatus: (id) => store.status(id),

    async stop() {
      if (stopped) return;
      stopped = true;
      bootAbort.abort();
      for (const entry of inflight.values()) entry.controller.abort();
      await server.stop();
      current = { phase: "stopped", reason: "stopped" };
      for (const fn of listeners) fn(current);
    },
  };
}
