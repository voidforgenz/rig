/**
 * Finding the newest release and bringing it to `updates/<version>/`, every check passed. Rig sends
 * no version or identifier: the requests are the ones a browser downloading the files would make.
 */
import { lstatSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { appName, finishStaged, partialDir, promote, type StagedBy } from "./folder.ts";
import { hashFile } from "./hash.ts";
import { type Refusal, readUpdateList, type UpdateFile } from "./list.ts";
import type { UpdateSource } from "./source.ts";

const LIST_TIMEOUT_MS = 15_000;
/** A list is under 2 KB. */
const LIST_LIMIT = 64 * 1024;
/** No bytes for this long ends a download. */
const STALL_MS = 60_000;
/** macOS checks a new app the first time it runs. */
const RUN_TIMEOUT_MS = 60_000;

export interface Found {
  version: string;
  file: UpdateFile;
  /** The signed list as it came, kept beside the app. */
  text: string;
  signature: string;
}

export type Looked =
  | { found: Found }
  /**
   * Nothing to install. `none`: the newest release has no signed list. `unsigned` is the version it
   * claims to be, good only for giving up a download of it.
   */
  | { found?: undefined; why: Refusal | "none"; unsigned?: string };

export type Run = (cmd: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

async function getText(url: string, signal: AbortSignal): Promise<string | undefined> {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(LIST_TIMEOUT_MS)]);
  const response = await fetch(url, { signal: timeout, headers: { "user-agent": "rig" } });
  if (response.status === 404) {
    await response.body?.cancel();
    return undefined;
  }
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).host}`);
  const text = await response.text();
  if (text.length > LIST_LIMIT) throw new Error("the update list is too long");
  return text;
}

/** Reads the newest release's list. Throws when it can't be reached. */
export async function look(
  source: UpdateSource,
  o: { current: string; system: string; signal: AbortSignal },
): Promise<Looked> {
  const [text, signature] = await Promise.all([
    getText(source.list, o.signal),
    getText(source.signature, o.signal),
  ]);
  // A release has no signature until the maintainer has checked and signed it, or once withdrawn.
  if (text === undefined || signature === undefined) {
    const unsigned = /"version":\s*"([\d.]+)"/.exec(text ?? "")?.[1];
    return { why: "none", ...(unsigned ? { unsigned } : {}) };
  }
  const list = readUpdateList({ text, signature, publicKey: source.publicKey, ...o });
  if (!list.ok) return { why: list.why };
  return { found: { version: list.version, file: list.file, text, signature } };
}

/** Streams `url` to `dest`. The size and the hash must be the list's. */
async function download(
  url: string,
  dest: string,
  file: UpdateFile,
  o: { signal: AbortSignal; stallMs?: number; onProgress(received: number): void },
): Promise<void> {
  const stalled = new AbortController();
  const stall = () => stalled.abort(new Error("the download stopped"));
  let timer = setTimeout(stall, o.stallMs ?? STALL_MS);
  const out = await open(dest, "w");
  try {
    const response = await fetch(url, {
      signal: AbortSignal.any([o.signal, stalled.signal]),
      headers: { "user-agent": "rig" },
    });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status} for the download`);
    const hasher = new Bun.CryptoHasher("sha256");
    let received = 0;
    for await (const chunk of response.body) {
      clearTimeout(timer);
      timer = setTimeout(stall, o.stallMs ?? STALL_MS);
      received += chunk.length;
      if (received > file.size) throw new Error("the download is larger than it should be");
      hasher.update(chunk);
      await out.write(chunk);
      o.onProgress(received);
    }
    if (received !== file.size) throw new Error("the download was cut short");
    if (hasher.digest("hex") !== file.sha256) throw new Error("the download's checksum is wrong");
  } finally {
    clearTimeout(timer);
    await out.close();
  }
}

/** The system's own tar: on Windows by path, since Git's can't read a .zip. */
export function tarCommand(platform: NodeJS.Platform, env = process.env): string {
  if (platform === "win32") return join(env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  return platform === "darwin" ? "/usr/bin/tar" : "tar";
}

const runCommand: Run = async (cmd) => {
  // Not this Rig's own variables: one of them would make the new app something other than `rig`.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("RIG_")),
  );
  const proc = Bun.spawn(cmd, {
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: RUN_TIMEOUT_MS,
    windowsHide: true,
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
};

/**
 * On a Mac, the new app must be signed by whoever signed this one, and Apple must have issued the
 * certificate. A Rig built without signing has no team to compare, so it asks for nothing here.
 */
async function sameTeam(exe: string, app: string, run: Run): Promise<void> {
  const shown = await run(["/usr/bin/codesign", "--display", "--verbose=2", exe]);
  const team = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(shown.stderr)?.[1];
  if (!team) return;
  const rule = `=anchor apple generic and certificate leaf[subject.OU] = "${team}"`;
  const checked = await run(["/usr/bin/codesign", "--verify", "--strict", "-R", rule, app]);
  if (checked.code !== 0) throw new Error("the new app isn't signed by the same developer");
}

/** Downloads and checks one version. A failure leaves nothing behind. */
export async function stage(
  found: Found,
  source: UpdateSource,
  o: {
    home: string;
    /** The app being replaced. */
    exe: string;
    platform: NodeJS.Platform;
    by: () => StagedBy;
    signal: AbortSignal;
    onProgress(received: number): void;
    stallMs?: number;
    run?: Run;
  },
): Promise<void> {
  const run = o.run ?? runCommand;
  const { version, file } = found;
  const dir = partialDir(o.home);
  try {
    const archive = join(dir, file.archive);
    await download(source.file(version, file.archive), archive, file, o);
    const inside = `${file.archive.replace(/\.(zip|tar\.gz)$/, "")}/${appName(o.platform)}`;
    const unpacked = join(dir, "unpacked");
    mkdirSync(unpacked);
    const tar = await run([tarCommand(o.platform), "-xf", archive, "-C", unpacked, inside]);
    if (tar.code !== 0) throw new Error(`couldn't unpack it: ${tar.stderr.trim()}`);
    const app = join(dir, appName(o.platform));
    if (!lstatSync(join(unpacked, inside)).isFile()) throw new Error("the archive holds no app");
    renameSync(join(unpacked, inside), app);
    rmSync(unpacked, { recursive: true });
    rmSync(archive);
    if ((await hashFile(app)) !== file.app) throw new Error("the app's checksum is wrong");
    if (o.platform === "darwin") await sameTeam(o.exe, app, run);
    const out = await run([app, "--version"]);
    if (out.code !== 0 || !`${out.stdout.trim()} `.startsWith(`rig ${version} `)) {
      throw new Error("the new app doesn't start");
    }
    o.signal.throwIfAborted();
    finishStaged(dir, found, o.by());
    // Only now: until here an older download could still be installed.
    promote(o.home, dir, version);
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
