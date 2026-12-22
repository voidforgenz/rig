/**
 * The signed update list a release carries: `update.json`, and `update.json.sig` with an ed25519
 * signature over its exact bytes. Nothing in the list is looked at before the signature holds, and a
 * list is an update only when it is newer than the Rig that reads it, so an old signed list can't
 * bring an old version back.
 */
import { createPublicKey, verify } from "node:crypto";
import { z } from "zod";

export const LIST_FILE = "update.json";
export const SIGNATURE_FILE = "update.json.sig";

/** One system's app in a release. */
export interface UpdateFile {
  /** The archive's file name on the release. */
  archive: string;
  /** The archive's sha256, hex. */
  sha256: string;
  /** The archive's size in bytes. */
  size: number;
  /** The sha256 of the app inside, hex: checked again just before it replaces the running one. */
  app: string;
}

export interface UpdateList {
  v: 1;
  version: string;
  /** By `<os>-<cpu>` as Node names them: `darwin-arm64`, `win32-x64`. */
  files: Record<string, UpdateFile>;
}

const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const LIST = z.object({
  v: z.literal(1),
  version: z.string().regex(VERSION),
  files: z.record(
    z.string(),
    z.object({
      // A plain file name: it becomes part of an address and of a path.
      archive: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*\.(zip|tar\.gz)$/),
      sha256: hash,
      size: z.number().int().positive(),
      app: hash,
    }),
  ),
});

/** `not newer` is the everyday answer; the others mean something is wrong with the release. */
export type Refusal = "signature" | "shape" | "not newer" | "no app";

export type ReadList =
  { ok: true; version: string; file: UpdateFile } | { ok: false; why: Refusal; version?: string };

/** The key's `<os>-<cpu>` for the machine Rig runs on. */
export const thisSystem = (): string => `${process.platform}-${process.arch}`;

/** `a` is a later version than `b`; false when either isn't a plain `1.2.3`. */
export function isNewer(a: string, b: string): boolean {
  const [left, right] = [VERSION.exec(a), VERSION.exec(b)];
  if (!left || !right) return false;
  for (const i of [1, 2, 3]) {
    const difference = Number(left[i]) - Number(right[i]);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

/** `publicKey` is SPKI DER in base64, `signature` the 64 bytes in base64. False on anything odd. */
export function signatureHolds(text: string, signature: string, publicKey: string): boolean {
  try {
    const key = createPublicKey({
      key: Buffer.from(publicKey, "base64"),
      format: "der",
      type: "spki",
    });
    if (key.asymmetricKeyType !== "ed25519") return false;
    return verify(null, Buffer.from(text), key, Buffer.from(signature.trim(), "base64"));
  } catch {
    return false;
  }
}

export function readUpdateList(o: {
  text: string;
  signature: string;
  publicKey: string;
  /** The version installed now. */
  current: string;
  system: string;
}): ReadList {
  if (!signatureHolds(o.text, o.signature, o.publicKey)) return { ok: false, why: "signature" };
  let json: unknown;
  try {
    json = JSON.parse(o.text);
  } catch {
    return { ok: false, why: "shape" };
  }
  const list = LIST.safeParse(json);
  if (!list.success) return { ok: false, why: "shape" };
  const { version, files } = list.data;
  if (!isNewer(version, o.current)) return { ok: false, why: "not newer", version };
  const file = Object.hasOwn(files, o.system) ? files[o.system] : undefined;
  return file ? { ok: true, version, file } : { ok: false, why: "no app", version };
}
