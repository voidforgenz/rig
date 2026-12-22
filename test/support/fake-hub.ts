/**
 * A Hugging Face stand-in for unit tests (Bun.serve on a random port): model manifests at
 * `/v2/<repo>/manifests/<quant>`, files at any path with `Range: bytes=<n>-` support (206 /
 * 416), and one-shot fault modes: ignore the range, cut the connection part-way through a body, or
 * stall part-way and never finish. Records every request's path, range and user agent.
 */

export interface HubRequest {
  path: string;
  range: string | null;
  userAgent: string | null;
}

export interface FakeHub {
  baseUrl: string;
  requests: HubRequest[];
  /** Manifest bodies by model id (`owner/repo:quant`); a missing id answers 404. */
  manifests: Record<string, unknown>;
  /** File bodies by URL path (e.g. `/owner/repo/resolve/main/x.gguf`); a missing path answers 404. */
  files: Record<string, Uint8Array>;
  /** When true, file requests answer 200 with the whole body even when a range was asked for. */
  ignoreRange: boolean;
  /** The next file response sends this many bytes, then the connection drops. Cleared after use. */
  dropAfter?: number;
  /** The next file response sends this many bytes, then never finishes. Cleared after use. */
  stallAfter?: number;
  stop(): void;
}

const MANIFEST = /^\/v2\/(.+)\/manifests\/([^/]+)$/;

/** A body that sends `head`, then errors (`drop`) or stays open forever (`stall`). */
function partialBody(head: Uint8Array, end: "drop" | "stall"): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(head);
      if (end === "drop") {
        // Give the head time to reach the client before the connection goes.
        await Bun.sleep(20);
        // Erroring the stream resets the connection; no reason, so Bun logs nothing.
        controller.error();
      }
    },
  });
}

export function fakeHub(): FakeHub {
  const requests: HubRequest[] = [];
  const state: FakeHub = {
    baseUrl: "",
    requests,
    manifests: {},
    files: {},
    ignoreRange: false,
    stop: () => server.stop(true),
  };
  const server = Bun.serve({
    // Not every address: a fake llama-server on 127.0.0.1 could then share the port and answer for it.
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = decodeURIComponent(new URL(req.url).pathname);
      const range = req.headers.get("range");
      requests.push({ path, range, userAgent: req.headers.get("user-agent") });

      const m = MANIFEST.exec(path);
      if (m) {
        const body = state.manifests[`${m[1]}:${m[2]}`];
        return body === undefined
          ? Response.json({ error: "not found" }, { status: 404 })
          : Response.json(body);
      }

      const file = state.files[path];
      if (!file) return new Response("not found", { status: 404 });
      const start = !state.ignoreRange && range ? Number(/^bytes=(\d+)-$/.exec(range)?.[1]) : 0;
      if (start >= file.length && start > 0) {
        return new Response(null, {
          status: 416,
          headers: { "content-range": `bytes */${file.length}` },
        });
      }
      const body = file.subarray(start);
      const headers: Record<string, string> = { "content-length": String(body.length) };
      if (start > 0) headers["content-range"] = `bytes ${start}-${file.length - 1}/${file.length}`;
      const status = start > 0 ? 206 : 200;

      const cut = state.dropAfter ?? state.stallAfter;
      if (cut !== undefined) {
        const end = state.dropAfter !== undefined ? "drop" : "stall";
        state.dropAfter = undefined;
        state.stallAfter = undefined;
        return new Response(partialBody(body.subarray(0, cut), end), { status, headers });
      }
      return new Response(body, { status, headers });
    },
  });
  state.baseUrl = `http://127.0.0.1:${server.port}`;
  return state;
}
