/**
 * Puts the bundled plugin on disk where Claude Code can load it. From source the files already sit
 * in the tree, so the source folder is used as is. In a compiled binary they are embedded under
 * `/$bunfs/` (`B:/~BUN/` or `B:\~BUN\` on Windows) with flattened names, so they are written to
 * `<home>/bundled/<hash>/`, laid out by their manifest keys. Each content hash gets its own folder,
 * written whole into a temp folder and renamed into place, so a reader never sees half a bundle and
 * two Rigs starting at once agree on the result.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { nodePath } from "../platform/paths.ts";
import { COMPILED } from "../platform/self.ts";

const MARKER = ".complete";
const HASH_DIR = /^[0-9a-f]{12}$/;
const TMP_PREFIX = ".tmp-";
const KEEP_OLD_BUNDLE_MS = 7 * 24 * 60 * 60 * 1000;
const KEEP_TMP_MS = 60 * 60 * 1000;
/** Rename codes that mean the target folder is already there; win32 gives EPERM or EACCES. */
const TARGET_EXISTS = new Set(["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"]);
/** Rename codes a virus scanner or indexer holding a just-written file can cause on win32. */
const TRANSIENT = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_TRIES = 5;
const RENAME_WAIT_MS = 50;

/** A path inside a compiled binary's embedded file system; Bun gives win32 assets `B:/~BUN/`. */
export function isEmbedded(path: string): boolean {
  return path.startsWith("/$bunfs/") || /^[A-Za-z]:[\\/]~BUN[\\/]/.test(path);
}

/** First 12 hex chars of a sha256 over every key (sorted) and its file's bytes. */
export function bundleHash(files: Record<string, string>): string {
  const hash = createHash("sha256");
  for (const key of Object.keys(files).sort()) {
    hash.update(`${key}\0`);
    hash.update(readFileSync(files[key] as string));
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 12);
}

/** Where the posix key `rel` (`skills/do/SKILL.md`) lands under `dir` on the platform. */
export function bundleFilePath(
  dir: string,
  rel: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return nodePath(platform).join(dir, ...rel.split("/"));
}

export interface EnsureBundleOptions {
  /** Rig's home (`~/.rig`); nothing is written outside it. */
  home: string;
  /** Posix relative path -> file path, as `BUNDLE_FILES`. */
  files: Record<string, string>;
  /** The plugin folder in the source tree, returned as is when nothing is embedded. */
  sourceDir: string;
  platform?: NodeJS.Platform;
  now?: () => number;
  embedded?: (path: string) => boolean;
  /** A compiled binary has no source tree, so files that don't look embedded are an error. */
  compiled?: boolean;
  /** `renameSync`, swappable to test the retry. */
  rename?: (from: string, to: string) => void;
}

function errorCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | undefined)?.code;
}

/**
 * The plugin folder to hand to Claude Code: `sourceDir` when running from source, else the
 * unpacked `<home>/bundled/<hash>`. Disk errors while unpacking throw, as does a compiled binary
 * whose files don't look embedded.
 */
export function ensureBundle(opts: EnsureBundleOptions): string {
  const { home, files, sourceDir, platform = process.platform, now = Date.now } = opts;
  const embedded = opts.embedded ?? isEmbedded;
  if (!Object.values(files).some(embedded)) {
    if (!(opts.compiled ?? COMPILED)) return sourceDir;
    const first = Object.values(files)[0] ?? "(none)";
    throw new Error(`this build's bundled files are not embedded (first is ${first})`);
  }

  const path = nodePath(platform);
  const root = path.join(home, "bundled");
  const hash = bundleHash(files);
  const target = path.join(root, hash);
  const marker = path.join(target, MARKER);

  const whole =
    existsSync(marker) &&
    Object.keys(files).every((rel) => existsSync(bundleFilePath(target, rel, platform)));
  if (whole) {
    const t = new Date(now());
    try {
      utimesSync(marker, t, t);
    } catch {
      // only feeds pruning
    }
  } else {
    // A marker with files gone is a broken bundle: clear it so the install below replaces it.
    if (existsSync(marker)) rmSync(target, { recursive: true, force: true });
    const tmp = path.join(root, `${TMP_PREFIX}${process.pid}-${randomBytes(4).toString("hex")}`);
    for (const [rel, src] of Object.entries(files)) {
      const dest = bundleFilePath(tmp, rel, platform);
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, readFileSync(src));
    }
    writeFileSync(path.join(tmp, MARKER), "");
    install(tmp, target, marker, opts.rename ?? renameSync);
  }

  prune(root, hash, now(), platform);
  return target;
}

/**
 * Renames the finished temp folder onto `target`, or drops it when another run got there first.
 * A file briefly held open (win32) gets a few short retries.
 */
function install(
  tmp: string,
  target: string,
  marker: string,
  rename: (from: string, to: string) => void,
): void {
  let replaced = false;
  for (let attempt = 1; ; attempt++) {
    try {
      rename(tmp, target);
      return;
    } catch (err) {
      const code = errorCode(err) ?? "";
      if (existsSync(marker)) {
        rmSync(tmp, { recursive: true, force: true });
        return;
      }
      if (TARGET_EXISTS.has(code) && existsSync(target) && !replaced) {
        // An earlier run stopped before its marker: replace its folder, then try again.
        replaced = true;
        rmSync(target, { recursive: true, force: true });
        continue;
      }
      if (TRANSIENT.has(code) && attempt < RENAME_TRIES) {
        Bun.sleepSync(RENAME_WAIT_MS);
        continue;
      }
      throw err;
    }
  }
}

/** Drops other bundles unused for 7 days and temp folders over an hour old. Never throws. */
function prune(root: string, keep: string, now: number, platform: NodeJS.Platform): void {
  const path = nodePath(platform);
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return;
  }
  for (const name of names) {
    if (name === keep) continue;
    const dir = path.join(root, name);
    try {
      if (HASH_DIR.test(name)) {
        let used: number;
        try {
          used = statSync(path.join(dir, MARKER)).mtimeMs;
        } catch {
          used = statSync(dir).mtimeMs;
        }
        if (now - used > KEEP_OLD_BUNDLE_MS) rmSync(dir, { recursive: true, force: true });
      } else if (name.startsWith(TMP_PREFIX)) {
        const made = statSync(dir).mtimeMs;
        if (now - made > KEEP_TMP_MS) rmSync(dir, { recursive: true, force: true });
      }
    } catch {
      // best effort
    }
  }
}
