/**
 * Resumable, checksummed file download. Bytes stream to
 * `<dest>.part`; a later call resumes it with `Range: bytes=<n>-` (a server that answers 200 instead
 * of 206 gets a fresh full download). The finished part is hashed with macOS `shasum -a 256` in a
 * subprocess, then renamed to `dest` on a match. A mismatch deletes the part file. Abort and dropped
 * connections keep it, so the next call carries on. Files are ~20 GB: nothing is held in memory
 * beyond one chunk.
 */
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";

export type DownloadErrorKind = "http" | "network" | "aborted" | "checksum";

export class DownloadError extends Error {
  constructor(
    readonly kind: DownloadErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "DownloadError";
  }
}

export interface DownloadProgress {
  /** Bytes on disk so far, resumed bytes included. */
  received: number;
  /** Full file size, when the server says. */
  total?: number;
}

export interface DownloadOptions {
  url: string;
  dest: string;
  /** Expected sha256, hex. */
  sha256: string;
  onProgress?: (progress: DownloadProgress) => void;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  fetch?: typeof fetch;
  /** sha256 hex of a file; defaults to `shasum256`. */
  hash?: (path: string) => Promise<string>;
}

/** sha256 of a file via `shasum -a 256`, streamed by the subprocess rather than read into memory. */
export async function shasum256(path: string): Promise<string> {
  const proc = Bun.spawn(["shasum", "-a", "256", path], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const sum = out.split(/\s/)[0] ?? "";
  if (code !== 0 || !/^[0-9a-f]{64}$/.test(sum)) {
    throw new Error(`shasum failed on ${path}: ${err.trim() || `exit ${code}`}`);
  }
  return sum;
}

async function sizeOf(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

function aborted(): DownloadError {
  return new DownloadError("aborted", "download cancelled");
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function download(opts: DownloadOptions): Promise<void> {
  const part = `${opts.dest}.part`;
  const doFetch = opts.fetch ?? fetch;
  const hash = opts.hash ?? shasum256;
  const { signal } = opts;
  if (signal?.aborted) throw aborted();

  await mkdir(dirname(opts.dest), { recursive: true });
  const have = await sizeOf(part);
  const headers: Record<string, string> = { ...opts.headers };
  if (have > 0) headers.range = `bytes=${have}-`;

  let response: Response;
  try {
    response = await doFetch(opts.url, { headers, signal });
  } catch (error) {
    if (signal?.aborted) throw aborted();
    throw new DownloadError("network", `${opts.url}: ${describe(error)}`);
  }

  // 416 with a part file: nothing left to fetch, so the part is complete (or wrong; the hash decides).
  if (!(response.status === 416 && have > 0)) {
    await receive(response, part, have, opts);
  }

  const expected = opts.sha256.toLowerCase();
  const actual = (await hash(part)).toLowerCase();
  if (actual !== expected) {
    await rm(part, { force: true });
    throw new DownloadError(
      "checksum",
      `checksum mismatch for ${opts.url}: expected ${expected}, got ${actual}`,
    );
  }
  await rename(part, opts.dest);
}

/** Streams the body into the part file: appended on 206, from scratch on 200. */
async function receive(
  response: Response,
  part: string,
  have: number,
  opts: DownloadOptions,
): Promise<void> {
  const { signal } = opts;
  const resumed = response.status === 206;
  if (!(response.ok && response.body) || (response.status !== 200 && !resumed)) {
    await response.body?.cancel().catch(() => {});
    throw new DownloadError("http", `${opts.url}: HTTP ${response.status}`);
  }
  if (resumed) {
    // A 206 must start where the part file ends, or appending would corrupt it.
    const start = /^bytes (\d+)-/.exec(response.headers.get("content-range") ?? "")?.[1];
    if (start !== undefined && Number(start) !== have) {
      await response.body.cancel().catch(() => {});
      throw new DownloadError("http", `${opts.url}: range starts at ${start}, expected ${have}`);
    }
  }

  let received = resumed ? have : 0;
  const length = response.headers.get("content-length");
  const total = length === null ? undefined : received + Number(length);

  const file = await open(part, resumed ? "a" : "w");
  const reader = response.body.getReader();
  try {
    for (;;) {
      const chunk = await reader.read().catch((error: unknown) => {
        if (signal?.aborted) throw aborted();
        throw new DownloadError("network", `${opts.url}: ${describe(error)}`);
      });
      if (chunk.done) break;
      await file.write(chunk.value);
      received += chunk.value.length;
      opts.onProgress?.({ received, total });
      if (signal?.aborted) throw aborted();
    }
  } finally {
    await reader.cancel().catch(() => {});
    await file.close();
  }
  if (total !== undefined && received !== total) {
    throw new DownloadError("network", `${opts.url}: connection closed at ${received} of ${total}`);
  }
}
