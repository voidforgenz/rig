/** The files a GitHub release carries, for package.ts. */
import { basename } from "node:path";
import type { UpdateFile, UpdateList } from "../src/update/list.ts";
import type { Target } from "./build-lib.ts";

export interface Download {
  /** The build's file in `dist/`. */
  built: string;
  /** The executable's name on the release. */
  app: string;
  /** The archive's name: the same app with its licences. */
  archive: string;
  /** The executable's name inside the archive. */
  inside: string;
}

const OS_NAMES: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "macos",
  linux: "linux",
  win32: "windows",
};

/**
 * No version in the names, so `releases/latest/download/<name>` always gives the newest. Linux gets
 * a .tar.gz: it keeps the executable bit with the tools every distribution has.
 */
export function downloadOf(target: Target): Download {
  const name = `rig-${OS_NAMES[target.os] ?? target.os}-${target.cpu}`;
  const exe = target.os === "win32" ? ".exe" : "";
  return {
    built: target.file,
    app: `${name}${exe}`,
    archive: `${name}${target.os === "linux" ? ".tar.gz" : ".zip"}`,
    inside: `rig${exe}`,
  };
}

/** The OpenTUI package files an archive must carry: the licences of what its library contains. */
export function isLicense(name: string): boolean {
  return /^(LICENSE|PATENTS|AUTHORS|FFMPEG-SOURCE)/.test(name);
}

/** `SHA256SUMS`, in the form `sha256sum --check` reads. */
export function sumsText(sums: ReadonlyArray<{ file: string; sha256: string }>): string {
  return sums
    .map(({ file, sha256 }) => `${sha256}  ${basename(file)}\n`)
    .sort((a, b) => (a.slice(66) < b.slice(66) ? -1 : 1))
    .join("");
}

/** `update.json`: what an older Rig reads to update itself. It counts for nothing until signed. */
export function updateListText(
  version: string,
  apps: ReadonlyArray<UpdateFile & { target: Pick<Target, "os" | "cpu"> }>,
): string {
  const files = Object.fromEntries(
    apps.map(({ target, archive, sha256, size, app }) => [
      `${target.os}-${target.cpu}`,
      { archive, sha256, size, app },
    ]),
  );
  const list: UpdateList = { v: 1, version, files };
  return `${JSON.stringify(list, null, 2)}\n`;
}
