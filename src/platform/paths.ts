/**
 * Path text by platform. On darwin and linux only `/` separates: a backslash is an escape in pastes
 * and shell commands. On win32 `\` and `/` both separate, and drive-letter (`C:\`, `C:/`), UNC
 * (`\\server\share`) and rooted paths are absolute. Callers pass the platform so tests try both.
 */
import { posix, win32 } from "node:path";

const DRIVE = /^[A-Za-z]:[\\/]/;

export function isSeparator(c: string | undefined, platform: NodeJS.Platform = process.platform) {
  return c === "/" || (platform === "win32" && c === "\\");
}

export function splitPath(path: string, platform: NodeJS.Platform = process.platform): string[] {
  return path.split(platform === "win32" ? /[\\/]/ : "/");
}

/** The last `n` segments, separators as written: `a/b/c` → `b/c`; the whole path when shorter. */
export function lastSegments(
  path: string,
  n: number,
  platform: NodeJS.Platform = process.platform,
): string {
  let at = path.length;
  for (let i = 0; i < n; i++) {
    do at--;
    while (at >= 0 && !isSeparator(path[at], platform));
    if (at < 0) return path;
  }
  return path.slice(at + 1);
}

/** The text after the last separator. */
export function basename(path: string, platform: NodeJS.Platform = process.platform): string {
  return lastSegments(path, 1, platform);
}

export function isAbsolutePath(path: string, platform: NodeJS.Platform = process.platform) {
  if (platform !== "win32") return path.startsWith("/");
  return DRIVE.test(path) || isSeparator(path[0], platform);
}

/** `~` or a path under it (`~/a`; `~\a` on win32). */
export function isHomePath(path: string, platform: NodeJS.Platform = process.platform) {
  return path === "~" || (path[0] === "~" && isSeparator(path[1], platform));
}

/**
 * How many characters of `path` spell `dir`, when `path` is `dir` or under it. On win32 case does
 * not matter and any run of separators matches one (`C:\\Users` as JSON writes it).
 */
export function dirPrefixLength(
  path: string,
  dir: string,
  platform: NodeJS.Platform = process.platform,
): number | undefined {
  if (platform !== "win32") {
    return path === dir || path.startsWith(`${dir}/`) ? dir.length : undefined;
  }
  const parts = dir
    .replace(/[\\/]+$/, "")
    .split(/[\\/]+/)
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${parts.join("[\\\\/]+")}(?=[\\\\/]|$)`, "i").exec(path)?.[0].length;
}

/** `path` is `dir` or under it; on win32 as `dirPrefixLength` compares. */
export function isWithin(path: string, dir: string, platform: NodeJS.Platform = process.platform) {
  return dirPrefixLength(path, dir, platform) !== undefined;
}

/**
 * `path` with the home folder written as `~` (`~/.local/bin/claude`); a path outside home, or any
 * path when home is a root (`/`, `C:\`), as is.
 */
export function tildeHome(
  path: string,
  home: string | undefined,
  platform: NodeJS.Platform = process.platform,
): string {
  const dir = home?.replace(platform === "win32" ? /[\\/]+$/ : /\/+$/, "");
  if (!dir || (platform === "win32" && /^[A-Za-z]:$/.test(dir))) return path;
  const n = dirPrefixLength(path, dir, platform);
  return n === undefined ? path : `~${path.slice(n)}`;
}

/** Node's path functions for the platform. */
export function nodePath(platform: NodeJS.Platform = process.platform): typeof posix {
  return platform === "win32" ? win32 : posix;
}
