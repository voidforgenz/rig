import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DownloadError } from "../../../src/runner/download.ts";
import { DEFAULT_LOCAL_MODEL, DEFAULT_OBSERVER_MODEL } from "../../../src/runner/model-id.ts";
import { createModelStore, PINNED_MODELS } from "../../../src/runner/model-store.ts";
import { type FakeHub, fakeHub } from "../../support/fake-hub.ts";

const ID = "someone/Tiny-GGUF:Q4_K_M";
const FILE = "Tiny-Q4_K_M.gguf";
const SHA = "c".repeat(64);
const bytes = new Uint8Array(30_000).map((_, i) => i % 199);

const manifest = (file: string, size: number, sha256: string) => ({
  ggufFile: { rfilename: file, size, lfs: { sha256 } },
});

let hub: FakeHub;
let root: string;
let hashed: string[];
const hashAs = (sum: string) => async (path: string) => {
  hashed.push(path);
  return sum;
};
const store = (sum = SHA) => createModelStore({ root, hubUrl: hub.baseUrl, hash: hashAs(sum) });

beforeEach(() => {
  hub = fakeHub();
  hub.manifests[ID] = manifest(FILE, bytes.length, SHA);
  hub.files[`/someone/Tiny-GGUF/resolve/main/${FILE}`] = bytes;
  root = mkdtempSync(join(tmpdir(), "rig-models-"));
  hashed = [];
});
afterEach(() => {
  hub.stop();
  rmSync(root, { recursive: true, force: true });
});

describe("localPath", () => {
  test("is undefined before the download and the file after, without asking the hub", async () => {
    expect(await store().localPath(ID)).toBeUndefined();
    const path = await store().ensure(ID);
    const before = hub.requests.length;
    expect(await store().localPath(ID)).toBe(path);
    expect(hub.requests.length).toBe(before);
  });

  test("a pinned default is found by its file name", async () => {
    const pinned = PINNED_MODELS[DEFAULT_LOCAL_MODEL];
    if (!pinned) throw new Error("no pin");
    writeFileSync(join(root, pinned.file), "x");
    expect(await store().localPath(DEFAULT_LOCAL_MODEL)).toBe(join(root, pinned.file));
    expect(hub.requests).toEqual([]);
  });
});

describe("knownPath", () => {
  test("a pinned default's path is known before it is downloaded, without asking the hub", async () => {
    const pinned = PINNED_MODELS[DEFAULT_LOCAL_MODEL];
    if (!pinned) throw new Error("no pin");
    expect(await store().knownPath(DEFAULT_LOCAL_MODEL)).toBe(join(root, pinned.file));
    expect(existsSync(join(root, pinned.file))).toBe(false);
    expect(hub.requests).toEqual([]);
  });

  test("another model is unknown until its sidecar exists, then is where ensure put it", async () => {
    expect(await store().knownPath(ID)).toBeUndefined();
    const path = await store().ensure(ID);
    const before = hub.requests.length;
    expect(await store().knownPath(ID)).toBe(path);
    expect(hub.requests.length).toBe(before);
  });
});

describe("resolve", () => {
  test("reads the manifest with llama.cpp's user agent", async () => {
    expect(await store().resolve(ID)).toEqual({ file: FILE, size: bytes.length, sha256: SHA });
    expect(hub.requests[0]).toEqual({
      path: "/v2/someone/Tiny-GGUF/manifests/Q4_K_M",
      range: null,
      userAgent: "llama-cpp",
    });
  });

  test("a manifest without ggufFile says so", async () => {
    hub.manifests[ID] = { config: {} };
    await expect(store().resolve(ID)).rejects.toThrow(/no ggufFile/);
  });

  test("a manifest with a malformed ggufFile is an error", async () => {
    hub.manifests[ID] = { ggufFile: { rfilename: FILE, size: "big" } };
    await expect(store().resolve(ID)).rejects.toThrow(/manifest/);
  });

  test("an HTTP error names the status", async () => {
    await expect(store().resolve("someone/Missing-GGUF:Q4_K_M")).rejects.toThrow(/404/);
  });

  test("an invalid id is an error", async () => {
    await expect(store().resolve("qwen3-coder:latest")).rejects.toThrow(/not a model id/);
    expect(hub.requests).toHaveLength(0);
  });

  test("a default model's file name and sha256 come from code, not the manifest", async () => {
    hub.manifests[DEFAULT_LOCAL_MODEL] = manifest("other.gguf", 123, "d".repeat(64));
    expect(await store().resolve(DEFAULT_LOCAL_MODEL)).toEqual({
      file: "Qwen3.6-35B-A3B-UD-Q4_K_M.gguf",
      size: 123,
      sha256: "ac0e2c1189e055faa36eff361580e79c5bd6f8e76bffb4ce547f167d53e31a61",
    });
  });
});

describe("pinned defaults", () => {
  test("match the design", () => {
    expect(PINNED_MODELS[DEFAULT_OBSERVER_MODEL]).toEqual({
      file: "Qwen3-4B-Instruct-2507-Q4_K_M.gguf",
      sha256: "3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597",
    });
    expect(PINNED_MODELS[DEFAULT_LOCAL_MODEL]).toEqual({
      file: "Qwen3.6-35B-A3B-UD-Q4_K_M.gguf",
      sha256: "ac0e2c1189e055faa36eff361580e79c5bd6f8e76bffb4ce547f167d53e31a61",
    });
  });
});

describe("ensure", () => {
  test("downloads, reports progress, writes the sidecar and returns the path", async () => {
    const progress: number[] = [];
    const path = await store().ensure(ID, (p) => progress.push(p.received));
    expect(path).toBe(join(root, FILE));
    expect(new Uint8Array(readFileSync(path))).toEqual(bytes);
    expect(progress.at(-1)).toBe(bytes.length);
    expect(JSON.parse(readFileSync(`${path}.sha256`, "utf8"))).toEqual({
      id: ID,
      file: FILE,
      sha256: SHA,
    });
  });

  test("a present file with its sidecar makes no request and is not re-hashed", async () => {
    await store().ensure(ID);
    hub.requests.length = 0;
    hashed = [];
    const again = createModelStore({ root, hubUrl: hub.baseUrl, hash: hashAs(SHA) });
    expect(await again.ensure(ID)).toBe(join(root, FILE));
    expect(hub.requests).toHaveLength(0);
    expect(hashed).toHaveLength(0);
  });

  test("a sidecar without its file re-downloads against the recorded sha, not the manifest", async () => {
    await store().ensure(ID);
    rmSync(join(root, FILE));
    hub.manifests[ID] = manifest(FILE, bytes.length, "e".repeat(64));
    hub.requests.length = 0;
    expect(await store().ensure(ID)).toBe(join(root, FILE));
    expect(hub.requests.map((r) => r.path)).toEqual([`/someone/Tiny-GGUF/resolve/main/${FILE}`]);
  });

  test("a checksum mismatch leaves no file, part or sidecar", async () => {
    const error = await store("f".repeat(64))
      .ensure(ID)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DownloadError);
    expect(existsSync(join(root, FILE))).toBe(false);
    expect(existsSync(join(root, `${FILE}.part`))).toBe(false);
    expect(existsSync(join(root, `${FILE}.sha256`))).toBe(false);
  });

  test("resumes a part file left by an earlier run", async () => {
    writeFileSync(join(root, `${FILE}.part`), bytes.subarray(0, 10_000));
    await store().ensure(ID);
    expect(hub.requests.at(-1)?.range).toBe("bytes=10000-");
    expect(new Uint8Array(readFileSync(join(root, FILE)))).toEqual(bytes);
  });

  test("a file in a repo subfolder is stored by its base name", async () => {
    hub.manifests[ID] = manifest(`Q4_K_M/${FILE}`, bytes.length, SHA);
    hub.files[`/someone/Tiny-GGUF/resolve/main/Q4_K_M/${FILE}`] = bytes;
    expect(await store().ensure(ID)).toBe(join(root, FILE));
  });

  test("a file name already pinned by another id is an error, not an overwrite", async () => {
    await store().ensure(ID);
    const other = "else/Tiny-GGUF:Q4_K_M";
    hub.manifests[other] = manifest(FILE, bytes.length, SHA);
    await expect(store().ensure(other)).rejects.toThrow(/already holds/);
  });

  test("a present default model makes no request and is not hashed", async () => {
    const pinned = PINNED_MODELS[DEFAULT_OBSERVER_MODEL];
    if (!pinned) throw new Error("no pin");
    writeFileSync(join(root, pinned.file), "weights");
    expect(await store().ensure(DEFAULT_OBSERVER_MODEL)).toBe(join(root, pinned.file));
    expect(hub.requests).toHaveLength(0);
    expect(hashed).toHaveLength(0);
  });

  test("a default model is checked against the pinned sha256, not the manifest's", async () => {
    const pinned = PINNED_MODELS[DEFAULT_LOCAL_MODEL];
    if (!pinned) throw new Error("no pin");
    const manifestSha = "d".repeat(64);
    hub.manifests[DEFAULT_LOCAL_MODEL] = manifest(pinned.file, bytes.length, manifestSha);
    hub.files[`/unsloth/Qwen3.6-35B-A3B-GGUF/resolve/main/${pinned.file}`] = bytes;

    const wrong = await store(manifestSha)
      .ensure(DEFAULT_LOCAL_MODEL)
      .catch((e: unknown) => e);
    expect((wrong as DownloadError).kind).toBe("checksum");

    expect(await store(pinned.sha256).ensure(DEFAULT_LOCAL_MODEL)).toBe(join(root, pinned.file));
    expect(existsSync(join(root, `${pinned.file}.sha256`))).toBe(false);
  });

  test("abort keeps the part file", async () => {
    hub.stallAfter = 5_000;
    const controller = new AbortController();
    const error = await store()
      .ensure(
        ID,
        (p) => {
          if (p.received >= 5_000) controller.abort();
        },
        controller.signal,
      )
      .catch((e: unknown) => e);
    expect((error as DownloadError).kind).toBe("aborted");
    expect(readFileSync(join(root, `${FILE}.part`)).length).toBe(5_000);
  });
});

describe("status", () => {
  test("a downloaded model reads from disk with no request", async () => {
    await store().ensure(ID);
    hub.requests.length = 0;
    expect(await store().status(ID)).toEqual({ downloaded: true, file: FILE, size: bytes.length });
    expect(hub.requests).toHaveLength(0);
  });

  test("a present default model reads from disk with no request", async () => {
    const pinned = PINNED_MODELS[DEFAULT_LOCAL_MODEL];
    if (!pinned) throw new Error("no pin");
    writeFileSync(join(root, pinned.file), "weights");
    expect(await store().status(DEFAULT_LOCAL_MODEL)).toEqual({
      downloaded: true,
      file: pinned.file,
      size: 7,
    });
    expect(hub.requests).toHaveLength(0);
  });

  test("a model not downloaded takes its size from the manifest", async () => {
    expect(await store().status(ID)).toEqual({
      downloaded: false,
      file: FILE,
      size: bytes.length,
    });
  });

  test("offline and not downloaded: not downloaded, no size, no throw", async () => {
    const offline = createModelStore({ root, hubUrl: "http://127.0.0.1:1", hash: hashAs(SHA) });
    expect(await offline.status(ID)).toEqual({ downloaded: false });
    const pinned = PINNED_MODELS[DEFAULT_LOCAL_MODEL];
    expect(await offline.status(DEFAULT_LOCAL_MODEL)).toEqual({
      downloaded: false,
      file: pinned?.file,
    });
  });
});
