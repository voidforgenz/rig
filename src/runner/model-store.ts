/**
 * The model store: GGUF files in `~/.rig/models`, one flat directory. `repo:quant` resolves through
 * Hugging Face's manifest endpoint (`/v2/<repo>/manifests/<quant>`: `ggufFile.rfilename`, `.size`,
 * `.lfs.sha256`). Models are pinned on first download: the two defaults by the file name and sha256
 * in `PINNED_MODELS`; any other model by the manifest's sha256, recorded in a `<file>.sha256`
 * sidecar (`{ id, file, sha256 }`). A pinned file that is present is used as is: no request, no
 * re-hash, so Rig starts offline.
 */
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import { type DownloadProgress, download } from "./download.ts";
import {
  DEFAULT_LOCAL_MODEL,
  DEFAULT_OBSERVER_MODEL,
  fileUrl,
  HF_URL,
  type ModelId,
  parseModelId,
} from "./model-id.ts";

/** Default models' files and checksums. These win over the manifest. */
export const PINNED_MODELS: Readonly<Record<string, { file: string; sha256: string }>> = {
  [DEFAULT_OBSERVER_MODEL]: {
    file: "Qwen3-4B-Instruct-2507-Q4_K_M.gguf",
    sha256: "3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597",
  },
  [DEFAULT_LOCAL_MODEL]: {
    file: "Qwen3.6-35B-A3B-UD-Q4_K_M.gguf",
    sha256: "ac0e2c1189e055faa36eff361580e79c5bd6f8e76bffb4ce547f167d53e31a61",
  },
};

export class ModelStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelStoreError";
  }
}

export interface ResolvedModel {
  /** Path of the file inside the repo (Hugging Face `rfilename`). */
  file: string;
  size: number;
  sha256: string;
}

export interface ModelStatus {
  downloaded: boolean;
  /** Local file name, when known. */
  file?: string;
  /** Bytes: on disk when downloaded, else from the manifest when reachable. */
  size?: number;
}

export interface ModelStore {
  resolve(id: string): Promise<ResolvedModel>;
  status(id: string): Promise<ModelStatus>;
  /** The local file when this model is pinned and present; never asks the network. */
  localPath(id: string): Promise<string | undefined>;
  /**
   * Where this model's file is or will be, when known without the network (a default model, or one
   * with a sidecar), downloaded or not.
   */
  knownPath(id: string): Promise<string | undefined>;
  /** The local file path, downloading first when needed. */
  ensure(
    id: string,
    onProgress?: (progress: DownloadProgress) => void,
    signal?: AbortSignal,
  ): Promise<string>;
}

export interface ModelStoreOptions {
  /** `~/.rig/models` in production. */
  root: string;
  /** Hugging Face base URL; tests point it at a fake. */
  hubUrl?: string;
  fetch?: typeof fetch;
  hash?: (path: string) => Promise<string>;
}

const SHA256 = z.string().regex(/^[0-9a-fA-F]{64}$/);
const manifestSchema = z.object({
  ggufFile: z
    .object({
      rfilename: z.string().min(1),
      size: z.number().int().nonnegative(),
      lfs: z.object({ sha256: SHA256 }),
    })
    .optional(),
});
const sidecarSchema = z.object({ id: z.string(), file: z.string().min(1), sha256: SHA256 });
type Sidecar = z.infer<typeof sidecarSchema>;

const SIDECAR = ".sha256";

function parse(id: string): ModelId {
  const r = parseModelId(id);
  if (!r.ok) throw new ModelStoreError(r.error);
  return r.value;
}

/** The local name for a repo path; rejects names that would leave the store directory. */
function localName(file: string): string {
  const name = basename(file);
  if (!name || name === "." || name === "..") {
    throw new ModelStoreError(`manifest names an unusable file: ${JSON.stringify(file)}`);
  }
  return name;
}

async function sizeIfPresent(path: string): Promise<number | undefined> {
  try {
    const s = await stat(path);
    return s.isFile() ? s.size : undefined;
  } catch {
    return undefined;
  }
}

async function readSidecar(path: string): Promise<Sidecar | undefined> {
  try {
    const parsed = sidecarSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function createModelStore(opts: ModelStoreOptions): ModelStore {
  const hubUrl = opts.hubUrl ?? HF_URL;
  const doFetch = opts.fetch ?? fetch;

  const resolve = async (id: string): Promise<ResolvedModel> => {
    const { repo, quant } = parse(id);
    let response: Response;
    try {
      response = await doFetch(`${hubUrl}/v2/${repo}/manifests/${quant}`, {
        headers: { "user-agent": "llama-cpp" },
      });
    } catch (error) {
      throw new ModelStoreError(
        `manifest for ${id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!response.ok) throw new ModelStoreError(`manifest for ${id}: HTTP ${response.status}`);
    const parsed = manifestSchema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw new ModelStoreError(`manifest for ${id} is not a model manifest`);
    const gguf = parsed.data.ggufFile;
    if (!gguf)
      throw new ModelStoreError(`manifest for ${id} has no ggufFile (no GGUF for ${quant})`);
    const pinned = PINNED_MODELS[id];
    return {
      file: pinned?.file ?? gguf.rfilename,
      size: gguf.size,
      sha256: (pinned?.sha256 ?? gguf.lfs.sha256).toLowerCase(),
    };
  };

  /** The sidecar recording this id, if any (scans the store's few sidecars). */
  const findSidecar = async (id: string): Promise<Sidecar | undefined> => {
    let names: string[];
    try {
      names = await readdir(opts.root);
    } catch {
      return undefined;
    }
    for (const name of names) {
      if (!name.endsWith(SIDECAR)) continue;
      const sidecar = await readSidecar(join(opts.root, name));
      if (sidecar?.id === id) return sidecar;
    }
    return undefined;
  };

  /** The local file this id is pinned to without asking the network, if known. */
  const knownFile = async (id: string): Promise<string | undefined> => {
    const pinned = PINNED_MODELS[id];
    if (pinned) return pinned.file;
    const sidecar = await findSidecar(id);
    return sidecar ? localName(sidecar.file) : undefined;
  };

  return {
    resolve,

    async status(id) {
      parse(id);
      const known = await knownFile(id);
      if (known) {
        const size = await sizeIfPresent(join(opts.root, known));
        if (size !== undefined) return { downloaded: true, file: known, size };
      }
      try {
        const r = await resolve(id);
        return { downloaded: false, file: localName(r.file), size: r.size };
      } catch {
        return known ? { downloaded: false, file: known } : { downloaded: false };
      }
    },

    async localPath(id) {
      parse(id);
      const known = await knownFile(id);
      if (!known) return undefined;
      const path = join(opts.root, known);
      return (await sizeIfPresent(path)) === undefined ? undefined : path;
    },

    async knownPath(id) {
      parse(id);
      const known = await knownFile(id);
      return known ? join(opts.root, known) : undefined;
    },

    async ensure(id, onProgress, signal) {
      const { repo } = parse(id);
      const pinned = PINNED_MODELS[id];
      const sidecar = pinned ? undefined : await findSidecar(id);

      // Already pinned and present: use it as is.
      const known = pinned?.file ?? (sidecar ? localName(sidecar.file) : undefined);
      if (known && (await sizeIfPresent(join(opts.root, known))) !== undefined) {
        return join(opts.root, known);
      }

      // A sidecar whose file is gone re-downloads against the recorded sha, without the manifest.
      const target = sidecar ?? (await resolve(id));
      const name = localName(target.file);
      const dest = join(opts.root, name);
      if (!pinned && !sidecar) {
        const holder = await readSidecar(`${dest}${SIDECAR}`);
        if (holder && holder.id !== id) {
          throw new ModelStoreError(`${name} already holds ${holder.id}; cannot store ${id} there`);
        }
      }

      await download({
        url: fileUrl(repo, target.file, hubUrl),
        dest,
        sha256: target.sha256,
        onProgress,
        signal,
        fetch: opts.fetch,
        hash: opts.hash,
      });
      if (!pinned && !sidecar) {
        const record: Sidecar = { id, file: target.file, sha256: target.sha256 };
        await writeFile(`${dest}${SIDECAR}`, `${JSON.stringify(record)}\n`);
      }
      return dest;
    },
  };
}
