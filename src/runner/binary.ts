/**
 * The pinned `llama-server` install. Rig runs one exact llama.cpp
 * release, fetched from GitHub and checksum-verified, into `<rig home>/bin/llama-<tag>/`. The release
 * tarball is one folder (`llama-<tag>/`) holding `llama-server` beside its dylibs, which it finds via
 * rpath, so the folder is kept whole. An install is finished only when its marker file exists: the
 * tarball is unpacked into a temp dir beside the target and renamed into place, so a failed or
 * interrupted install never leaves a half-installed directory behind.
 */
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type DownloadOptions, type DownloadProgress, download } from "./download.ts";

export interface BinaryPin {
  tag: string;
  asset: string;
  url: string;
  size: number;
  sha256: string;
}

export const LLAMA_PIN: BinaryPin = {
  tag: "b12110",
  asset: "llama-b12110-bin-macos-arm64.tar.gz",
  url: "https://github.com/ggml-org/llama.cpp/releases/download/b12110/llama-b12110-bin-macos-arm64.tar.gz",
  size: 16_650_691,
  sha256: "4f5b8de12e0b9516658ca6a5764c6ffb3d7c659c3dd538556b1413c7b4050662",
};

export interface BinaryDeps {
  pin?: BinaryPin;
  download?: (opts: DownloadOptions) => Promise<void>;
  /** Unpacks a .tar.gz into an existing directory; throws on failure. Defaults to `tar -xzf`. */
  untar?: (tarball: string, into: string) => Promise<void>;
  onProgress?: (progress: DownloadProgress) => void;
  signal?: AbortSignal;
}

const MARKER = ".rig-installed";
const SERVER = "llama-server";

async function tarExtract(tarball: string, into: string): Promise<void> {
  const proc = Bun.spawn(["tar", "-xzf", tarball, "-C", into], { stdout: "pipe", stderr: "pipe" });
  const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`tar failed: ${err.trim() || `exit ${code}`}`);
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

/** The directory holding `llama-server`: the unpack root, or the release's single top-level folder. */
async function findRoot(unpacked: string): Promise<string> {
  if (await exists(join(unpacked, SERVER))) return unpacked;
  const entries = await readdir(unpacked, { withFileTypes: true });
  const dirs = entries.filter((e) => e.isDirectory());
  const only = dirs.length === 1 ? dirs[0] : undefined;
  if (only && (await exists(join(unpacked, only.name, SERVER)))) return join(unpacked, only.name);
  throw new Error(`the tarball has no ${SERVER}`);
}

/** Absolute path to the pinned `llama-server`, downloading and installing it when missing. */
export async function ensureBinary(home: string, deps: BinaryDeps = {}): Promise<string> {
  const pin = deps.pin ?? LLAMA_PIN;
  const doDownload = deps.download ?? download;
  const untar = deps.untar ?? tarExtract;

  const bin = join(home, "bin");
  const target = join(bin, `llama-${pin.tag}`);
  const server = join(target, SERVER);
  if ((await exists(join(target, MARKER))) && (await exists(server))) return server;

  await mkdir(bin, { recursive: true });
  const tarball = join(bin, `llama-${pin.tag}.tar.gz`);
  const tmp = join(bin, `llama-${pin.tag}.tmp`);
  try {
    await doDownload({
      url: pin.url,
      dest: tarball,
      sha256: pin.sha256,
      onProgress: deps.onProgress,
      signal: deps.signal,
    });
    await rm(tmp, { recursive: true, force: true });
    await mkdir(tmp);
    try {
      await untar(tarball, tmp);
    } catch (error) {
      throw new Error(
        `could not unpack ${pin.asset}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const root = await findRoot(tmp);
    await writeFile(join(root, MARKER), `${pin.tag}\n`);
    await rm(target, { recursive: true, force: true });
    await rename(root, target);
  } finally {
    await rm(tmp, { recursive: true, force: true });
    await rm(tarball, { force: true });
  }
  return server;
}
