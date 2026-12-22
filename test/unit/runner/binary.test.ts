import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BinaryPin, ensureBinary } from "../../../src/runner/binary.ts";
import { shasum256 } from "../../../src/runner/download.ts";
import { type FakeHub, fakeHub } from "../../support/fake-hub.ts";

let hub: FakeHub;
let work: string;
let home: string;
let pin: BinaryPin;

/** A real .tar.gz holding `llama-b1/llama-server` (a shell script) and a fake dylib, like the release. */
async function buildTarball(): Promise<Uint8Array> {
  const src = join(work, "src");
  mkdirSync(join(src, "llama-b1"), { recursive: true });
  writeFileSync(join(src, "llama-b1", "llama-server"), "#!/bin/sh\necho fake\n", { mode: 0o755 });
  writeFileSync(join(src, "llama-b1", "libfake.dylib"), "dylib");
  const out = join(work, "fake.tar.gz");
  const proc = Bun.spawn(["tar", "-czf", out, "-C", src, "llama-b1"]);
  expect(await proc.exited).toBe(0);
  return new Uint8Array(readFileSync(out));
}

async function pinFor(bytes: Uint8Array, sha256?: string): Promise<BinaryPin> {
  const file = join(work, "pin.bin");
  writeFileSync(file, bytes);
  return {
    tag: "b1",
    asset: "fake.tar.gz",
    url: `${hub.baseUrl}/fake.tar.gz`,
    size: bytes.length,
    sha256: sha256 ?? (await shasum256(file)),
  };
}

beforeEach(async () => {
  hub = fakeHub();
  work = mkdtempSync(join(tmpdir(), "rig-binary-"));
  home = join(work, "home");
  const bytes = await buildTarball();
  hub.files["/fake.tar.gz"] = bytes;
  pin = await pinFor(bytes);
});
afterEach(() => {
  hub.stop();
  rmSync(work, { recursive: true, force: true });
});

const binDir = () => join(home, "bin");

describe("ensureBinary", () => {
  test("installs the release folder and returns the llama-server path", async () => {
    const path = await ensureBinary(home, { pin });
    expect(path).toBe(join(binDir(), "llama-b1", "llama-server"));
    expect(readFileSync(path, "utf8")).toContain("echo fake");
    expect(existsSync(join(binDir(), "llama-b1", "libfake.dylib"))).toBe(true);
    expect(readdirSync(binDir())).toEqual(["llama-b1"]);
  });

  test("forwards progress to the download", async () => {
    const seen: number[] = [];
    await ensureBinary(home, { pin, onProgress: (p) => seen.push(p.received) });
    expect(seen.at(-1)).toBe(pin.size);
  });

  test("a second call skips with no requests", async () => {
    await ensureBinary(home, { pin });
    const before = hub.requests.length;
    const path = await ensureBinary(home, { pin });
    expect(path).toBe(join(binDir(), "llama-b1", "llama-server"));
    expect(hub.requests.length).toBe(before);
  });

  test("a dir without the marker is reinstalled", async () => {
    mkdirSync(join(binDir(), "llama-b1"), { recursive: true });
    writeFileSync(join(binDir(), "llama-b1", "llama-server"), "half");
    const path = await ensureBinary(home, { pin });
    expect(readFileSync(path, "utf8")).toContain("echo fake");
  });

  test("a checksum mismatch leaves nothing behind", async () => {
    const bad = await pinFor(hub.files["/fake.tar.gz"] as Uint8Array, "b".repeat(64));
    await expect(ensureBinary(home, { pin: bad })).rejects.toThrow(/checksum/);
    expect(readdirSync(binDir())).toEqual([]);
  });

  test("a corrupt tarball leaves no install dir and no temp files", async () => {
    const junk = new TextEncoder().encode("this is not a tarball");
    hub.files["/fake.tar.gz"] = junk;
    const bad = await pinFor(junk);
    await expect(ensureBinary(home, { pin: bad })).rejects.toThrow(/unpack/);
    expect(readdirSync(binDir())).toEqual([]);
  });

  test("a tarball without llama-server is rejected and cleaned up", async () => {
    const src = join(work, "empty-src");
    mkdirSync(join(src, "x"), { recursive: true });
    writeFileSync(join(src, "x", "other"), "x");
    const out = join(work, "empty.tar.gz");
    expect(await Bun.spawn(["tar", "-czf", out, "-C", src, "x"]).exited).toBe(0);
    const bytes = new Uint8Array(readFileSync(out));
    hub.files["/fake.tar.gz"] = bytes;
    const bad = await pinFor(bytes);
    await expect(ensureBinary(home, { pin: bad })).rejects.toThrow(/llama-server/);
    expect(readdirSync(binDir())).toEqual([]);
  });
});
