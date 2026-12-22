/**
 * The update key and what is checked before it signs a release, for update-key.ts and update-sign.ts.
 * The private key is an item in the maintainer's Mac Keychain. It is never written to a file, printed,
 * or passed on a command line, where other processes could read it.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
} from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LIST_FILE, readUpdateList, SIGNATURE_FILE } from "../src/update/list.ts";
import { TARGETS } from "./build-lib.ts";
import { downloadOf } from "./package-lib.ts";

const SERVICE = "Rig update key";
const ACCOUNT = "rig-update";

/** Runs a command, with text for its stdin when it takes any. */
export type RunWith = (
  cmd: string[],
  stdin?: string,
) => { exitCode: number; stdout: string; stderr: string };

export const runWith: RunWith = (cmd, stdin) => {
  const out = Bun.spawnSync(cmd, { stdin: stdin === undefined ? "ignore" : Buffer.from(stdin) });
  return {
    exitCode: out.exitCode ?? 1,
    stdout: out.stdout.toString(),
    stderr: out.stderr.toString(),
  };
};

/** The key in the Keychain; macOS asks the user first. `keychain` is a file, for trying this out. */
export interface KeyStore {
  exists(): boolean;
  read(): string;
  add(privateKey: string): void;
}

export function keyStore(run: RunWith = runWith, keychain?: string): KeyStore {
  const at = keychain ? [keychain] : [];
  const find = ["/usr/bin/security", "find-generic-password", "-a", ACCOUNT, "-s", SERVICE];
  return {
    exists: () => run([...find, ...at]).exitCode === 0,
    read() {
      const out = run([...find, "-w", ...at]);
      if (out.exitCode !== 0) {
        throw new Error(`The update key can't be read from the Keychain: ${out.stderr.trim()}`);
      }
      return out.stdout.trim();
    },
    add(privateKey) {
      if (!/^[A-Za-z0-9+/=]+$/.test(privateKey)) throw new Error("That isn't a key.");
      if (this.exists()) throw new Error("The Keychain already has an update key.");
      // Through stdin, not as arguments. `-T ""`: no program may read it without asking.
      const where = keychain ? ` "${keychain}"` : "";
      const command = `add-generic-password -a "${ACCOUNT}" -s "${SERVICE}" -T "" -w "${privateKey}"${where}\n`;
      run(["/usr/bin/security", "-i"], command);
      // `security -i` ends with 0 whatever its commands did.
      if (!this.exists()) throw new Error("The Keychain didn't take the key.");
    },
  };
}

/** PKCS8 DER, base64. */
export function newPrivateKey(): string {
  const { privateKey } = generateKeyPairSync("ed25519");
  return privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
}

const load = (privateKey: string) => {
  try {
    const der = Buffer.from(privateKey, "base64");
    const key = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
    if (key.asymmetricKeyType === "ed25519") return key;
  } catch {}
  throw new Error("That isn't Rig's update key: expected an ed25519 private key.");
};

/** The half that goes in `src/update/key.ts`. */
export const publicHalf = (privateKey: string): string =>
  createPublicKey(load(privateKey)).export({ type: "spki", format: "der" }).toString("base64");

/** `src/update/key.ts` with this public key in it. */
export function withPublicKey(source: string, publicKey: string): string {
  const line = /^export const UPDATE_KEY =\s*"[^"]*";$/m;
  if (!line.test(source)) throw new Error("No UPDATE_KEY in src/update/key.ts.");
  return source.replace(line, `export const UPDATE_KEY = "${publicKey}";`);
}

export interface CheckedRelease {
  version: string;
  text: string;
  files: Array<{ system: string; archive: string; sha256: string; app: string; size: number }>;
}

const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

/**
 * Checks a release's downloaded files against each other: SHA256SUMS, the list, every archive, and the
 * app inside each. `unpack` gives the path of the app it took out of an archive.
 */
export function checkRelease(
  dir: string,
  tag: string,
  unpack: (archive: string, inside: string) => string,
): CheckedRelease {
  const sums = new Map(
    readFileSync(join(dir, "SHA256SUMS"), "utf8")
      .trim()
      .split("\n")
      .map((line) => [line.slice(66), line.slice(0, 64)] as const),
  );
  for (const file of readdirSync(dir)) {
    if (file === "SHA256SUMS" || file === SIGNATURE_FILE) continue;
    if (sums.get(file) !== sha256(join(dir, file)))
      throw new Error(`${file} doesn't match SHA256SUMS.`);
  }
  const text = readFileSync(join(dir, LIST_FILE), "utf8");
  const list = JSON.parse(text);
  if (tag !== `v${list.version}`) throw new Error(`The list is for ${list.version}, not ${tag}.`);
  const files = TARGETS.map((target) => {
    const system = `${target.os}-${target.cpu}`;
    const { app, archive, inside } = downloadOf(target);
    const entry = list.files?.[system];
    if (entry?.archive !== archive) throw new Error(`The list has no ${archive} for ${system}.`);
    if (sums.get(archive) !== entry.sha256)
      throw new Error(`The list's hash of ${archive} is wrong.`);
    if (Bun.file(join(dir, archive)).size !== entry.size) {
      throw new Error(`The list's size of ${archive} is wrong.`);
    }
    const folder = archive.replace(/\.(zip|tar\.gz)$/, "");
    const inner = sha256(unpack(join(dir, archive), `${folder}/${inside}`));
    if (inner !== entry.app || sums.get(app) !== entry.app) {
      throw new Error(`The app in ${archive} isn't the one in the list.`);
    }
    return { system, archive, sha256: entry.sha256, app: entry.app, size: entry.size };
  });
  if (Object.keys(list.files).length !== files.length)
    throw new Error("The list names more systems.");
  return { version: list.version, text, files };
}

/**
 * The signature, tried as a Rig would before it is given out: `publicKey` is the one in the source,
 * so a wrong Keychain key can't produce a release nobody can install.
 */
export function signRelease(
  release: CheckedRelease,
  privateKey: string,
  publicKey: string,
): string {
  const signature = sign(null, Buffer.from(release.text), load(privateKey)).toString("base64");
  for (const { system } of release.files) {
    const list = readUpdateList({
      text: release.text,
      signature,
      publicKey,
      current: "0.0.0",
      system,
    });
    if (!list.ok) throw new Error(`Rig would refuse this list on ${system}: ${list.why}.`);
  }
  return `${signature}\n`;
}
