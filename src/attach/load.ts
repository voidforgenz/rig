/**
 * Turns a dropped path or clipboard bytes into an attachment ready to send. The file is read at
 * once, since macOS screenshot temp files vanish within seconds. Limits are the Claude API's
 * (https://platform.claude.com/docs/en/build-with-claude/vision): 10 MB base64 per image, 8000 px
 * per side; current models look at up to 2576 px on the long edge, so larger images are shrunk
 * to that with `shrinkImage`.
 */
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { imageInfo } from "@opentui/core";
import { shrinkImage } from "../platform/image-tools.ts";

export const MAX_EDGE = 2576;
export const MAX_SIDE = 8000;
export const MAX_BASE64 = 10 * 1024 * 1024;

export interface Attachment {
  id: string;
  name: string;
  mimeType: string;
  width: number;
  height: number;
  /** Base64. */
  data: string;
}

export type Loaded =
  { ok: true; attachment: Attachment } | { ok: false; name: string; reason: string };

export interface LoadDeps {
  read(path: string): Promise<Uint8Array>;
  info(bytes: Uint8Array): { width: number; height: number; format: string };
  /** The image scaled so its long edge is `maxEdge`, or undefined when that failed. */
  shrink(bytes: Uint8Array, maxEdge: number): Promise<Uint8Array | undefined>;
  newId(): string;
}

const MIME_BY_FORMAT: Record<string, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

const readReason = (error: unknown): string => {
  const code = (error as { code?: string }).code;
  if (code === "ENOENT") return "the file is gone";
  if (code === "EACCES" || code === "EPERM") return "permission denied";
  return error instanceof Error ? error.message : String(error);
};

export async function loadImagePath(path: string, deps: LoadDeps): Promise<Loaded> {
  const name = basename(path);
  let bytes: Uint8Array;
  try {
    bytes = await deps.read(path);
  } catch (error) {
    return { ok: false, name, reason: readReason(error) };
  }
  return attachBytes(bytes, name, deps);
}

export async function attachBytes(
  original: Uint8Array,
  name: string,
  deps: LoadDeps,
): Promise<Loaded> {
  const measure = (bytes: Uint8Array) => {
    try {
      const info = deps.info(bytes);
      const mimeType = MIME_BY_FORMAT[info.format];
      return mimeType === undefined ? undefined : { ...info, mimeType };
    } catch {
      return undefined;
    }
  };
  let bytes = original;
  let size = measure(bytes);
  if (size === undefined) return { ok: false, name, reason: "not an image Rig can read" };
  if (Math.max(size.width, size.height) > MAX_EDGE) {
    const shrunk = await deps.shrink(bytes, MAX_EDGE);
    const shrunkSize = shrunk === undefined ? undefined : measure(shrunk);
    if (shrunk !== undefined && shrunkSize !== undefined) {
      bytes = shrunk;
      size = shrunkSize;
    }
  }
  if (Math.max(size.width, size.height) > MAX_SIDE) {
    return { ok: false, name, reason: "it is larger than 8000 px and couldn't be shrunk" };
  }
  const data = Buffer.from(bytes).toString("base64");
  if (data.length > MAX_BASE64) return { ok: false, name, reason: "it is over 10 MB" };
  return {
    ok: true,
    attachment: {
      id: deps.newId(),
      name,
      mimeType: size.mimeType,
      width: size.width,
      height: size.height,
      data,
    },
  };
}

/** A replayed image's bytes as an attachment; its size is 0x0 when it can't be decoded. */
export function replayedAttachment(mimeType: string, data: string): Attachment {
  let size = { width: 0, height: 0 };
  try {
    const { width, height } = imageInfo(new Uint8Array(Buffer.from(data, "base64")));
    size = { width, height };
  } catch {
    // shown without a size
  }
  return { id: randomUUID(), name: "image", mimeType, ...size, data };
}

export function realLoadDeps(): LoadDeps {
  return {
    read: (path) => Bun.file(path).bytes(),
    info: (bytes) => {
      const { width, height, format } = imageInfo(bytes);
      return { width, height, format };
    },
    shrink: (bytes, maxEdge) => shrinkImage(bytes, maxEdge),
    newId: () => randomUUID(),
  };
}
