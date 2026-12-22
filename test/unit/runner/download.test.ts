import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DownloadError, download, shasum256 } from "../../../src/runner/download.ts";
import { type FakeHub, fakeHub } from "../../support/fake-hub.ts";

const SHA = "a".repeat(64);
const okHash = async () => SHA;

let hub: FakeHub;
let dir: string;
let dest: string;
let url: string;
const content = new Uint8Array(200_000).map((_, i) => (i * 7) % 251);

beforeEach(() => {
  hub = fakeHub();
  hub.files["/m.gguf"] = content;
  url = `${hub.baseUrl}/m.gguf`;
  dir = mkdtempSync(join(tmpdir(), "rig-download-"));
  dest = join(dir, "m.gguf");
});
afterEach(() => {
  hub.stop();
  rmSync(dir, { recursive: true, force: true });
});

const read = (path: string) => new Uint8Array(readFileSync(path));

describe("download", () => {
  test("a fresh download lands at dest, with progress up to the total", async () => {
    const progress: { received: number; total?: number }[] = [];
    await download({ url, dest, sha256: SHA, hash: okHash, onProgress: (p) => progress.push(p) });
    expect(read(dest)).toEqual(content);
    expect(existsSync(`${dest}.part`)).toBe(false);
    expect(hub.requests[0]?.range).toBeNull();
    expect(progress.at(-1)).toEqual({ received: content.length, total: content.length });
  });

  test("passes extra headers", async () => {
    await download({
      url,
      dest,
      sha256: SHA,
      hash: okHash,
      headers: { "user-agent": "llama-cpp" },
    });
    expect(hub.requests[0]?.userAgent).toBe("llama-cpp");
  });

  test("resumes from a part file with a Range header", async () => {
    writeFileSync(`${dest}.part`, content.subarray(0, 50_000));
    const progress: { received: number; total?: number }[] = [];
    await download({ url, dest, sha256: SHA, hash: okHash, onProgress: (p) => progress.push(p) });
    expect(hub.requests[0]?.range).toBe("bytes=50000-");
    expect(read(dest)).toEqual(content);
    expect(progress[0]?.received).toBeGreaterThan(50_000);
    expect(progress.at(-1)).toEqual({ received: content.length, total: content.length });
  });

  test("a server that ignores the range (200) gets a full download, not an append", async () => {
    writeFileSync(`${dest}.part`, content.subarray(0, 50_000));
    hub.ignoreRange = true;
    await download({ url, dest, sha256: SHA, hash: okHash });
    expect(hub.requests[0]?.range).toBe("bytes=50000-");
    expect(read(dest)).toEqual(content);
  });

  test("a complete part file (416) is checked and moved into place", async () => {
    writeFileSync(`${dest}.part`, content);
    await download({ url, dest, sha256: SHA, hash: okHash });
    expect(read(dest)).toEqual(content);
  });

  test("a checksum mismatch deletes the part file and names both values", async () => {
    const error = (await download({
      url,
      dest,
      sha256: SHA,
      hash: async () => "b".repeat(64),
    }).catch((e: unknown) => e)) as DownloadError;
    expect(error).toBeInstanceOf(DownloadError);
    expect(error.kind).toBe("checksum");
    expect(error.message).toContain(SHA);
    expect(error.message).toContain("b".repeat(64));
    expect(existsSync(`${dest}.part`)).toBe(false);
    expect(existsSync(dest)).toBe(false);
  });

  test("the checksum compare ignores case", async () => {
    await download({ url, dest, sha256: SHA.toUpperCase(), hash: okHash });
    expect(existsSync(dest)).toBe(true);
  });

  test("a dropped connection keeps the part file; the next call resumes and finishes", async () => {
    hub.dropAfter = 80_000;
    const error = (await download({ url, dest, sha256: SHA, hash: okHash }).catch(
      (e: unknown) => e,
    )) as DownloadError;
    expect(error).toBeInstanceOf(DownloadError);
    expect(error.kind).toBe("network");
    expect(existsSync(dest)).toBe(false);
    const kept = read(`${dest}.part`);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(content.length);
    expect(kept).toEqual(content.subarray(0, kept.length));

    await download({ url, dest, sha256: SHA, hash: okHash });
    expect(hub.requests[1]?.range).toBe(`bytes=${kept.length}-`);
    expect(read(dest)).toEqual(content);
  });

  test("a body that ends short of its Content-Length keeps the part as a network error", async () => {
    const short = async () =>
      new Response(content.subarray(0, 1_000), {
        headers: { "content-length": String(content.length) },
      });
    const hash = async () => {
      throw new Error("must not hash a short file");
    };
    const error = (await download({
      url,
      dest,
      sha256: SHA,
      hash,
      fetch: short as unknown as typeof fetch,
    }).catch((e: unknown) => e)) as DownloadError;
    expect(error.kind).toBe("network");
    expect(read(`${dest}.part`).length).toBe(1_000);
  });

  test("abort keeps the part file and rejects as aborted", async () => {
    hub.stallAfter = 60_000;
    const controller = new AbortController();
    const error = (await download({
      url,
      dest,
      sha256: SHA,
      hash: okHash,
      signal: controller.signal,
      onProgress: (p) => {
        if (p.received >= 60_000) controller.abort();
      },
    }).catch((e: unknown) => e)) as DownloadError;
    expect(error).toBeInstanceOf(DownloadError);
    expect(error.kind).toBe("aborted");
    expect(read(`${dest}.part`)).toEqual(content.subarray(0, 60_000));
    expect(existsSync(dest)).toBe(false);
  });

  test("an already-aborted signal makes no request", async () => {
    const controller = new AbortController();
    controller.abort();
    const error = (await download({
      url,
      dest,
      sha256: SHA,
      hash: okHash,
      signal: controller.signal,
    }).catch((e: unknown) => e)) as DownloadError;
    expect(error.kind).toBe("aborted");
    expect(hub.requests).toHaveLength(0);
  });

  test("an HTTP error status is an http error and writes nothing", async () => {
    const error = (await download({
      url: `${hub.baseUrl}/missing.gguf`,
      dest,
      sha256: SHA,
      hash: okHash,
    }).catch((e: unknown) => e)) as DownloadError;
    expect(error.kind).toBe("http");
    expect(error.message).toContain("404");
    expect(existsSync(`${dest}.part`)).toBe(false);
  });

  test("connection refused is a network error", async () => {
    const error = (await download({
      url: "http://127.0.0.1:1/m.gguf",
      dest,
      sha256: SHA,
      hash: okHash,
    }).catch((e: unknown) => e)) as DownloadError;
    expect(error.kind).toBe("network");
  });

  test("hashes with the real shasum by default", async () => {
    const small = new TextEncoder().encode("hello rig\n");
    hub.files["/small.txt"] = small;
    const expected = new Bun.CryptoHasher("sha256").update(small).digest("hex");
    await download({ url: `${hub.baseUrl}/small.txt`, dest, sha256: expected });
    expect(read(dest)).toEqual(small);
    expect(await shasum256(dest)).toBe(expected);
  });
});
