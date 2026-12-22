/**
 * Putting one app file in another's place. A running app can be moved but, on Windows, not deleted or
 * written over, so the old one is kept under another name in the same folder until nothing runs it.
 */
import { randomInt } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  linkSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { hashFile } from "./hash.ts";

/** A new name beside the app each time: `.rig.old-<n>` or `.rig.new-<n>`. */
const beside = (exe: string, kind: "old" | "new") =>
  join(dirname(exe), `.${basename(exe)}.${kind}-${Date.now()}${randomInt(1e9)}`);

/** Installed by a package manager, which has to do the updating. */
const MANAGED =
  /[\\/](Cellar|Caskroom|node_modules|scoop|WinGet|WindowsApps|chocolatey)[\\/]|^\/(nix|snap|gnu)\//i;

/** Rig may replace its own file: no package manager put it there, and its folder can be written. */
export function canReplace(exe: string): boolean {
  if (MANAGED.test(exe)) return false;
  const probe = beside(exe, "new");
  try {
    writeFileSync(probe, "");
    rmSync(probe);
    return true;
  } catch {
    return false;
  }
}

/** `from` takes the place of `exe`. Anywhere but Windows `exe` exists at every moment. */
function moveOver(from: string, exe: string, aside: string, platform: NodeJS.Platform): void {
  if (platform !== "win32") {
    renameSync(from, exe);
    return;
  }
  renameSync(exe, aside);
  try {
    renameSync(from, exe);
  } catch (error) {
    renameSync(aside, exe);
    throw error;
  }
}

/**
 * Replaces `exe` with a copy of `app`, whose sha256 must be `sha256`: the copy is what gets checked,
 * as it is what will run. `before` is told where the old app goes, and runs before anything moves.
 */
export async function install(o: {
  app: string;
  sha256: string;
  exe: string;
  platform: NodeJS.Platform;
  before(backup: string): void;
}): Promise<void> {
  const [fresh, backup] = [beside(o.exe, "new"), beside(o.exe, "old")];
  try {
    copyFileSync(o.app, fresh);
    if ((await hashFile(fresh)) !== o.sha256) throw new Error("the downloaded app has changed");
    chmodSync(fresh, 0o755);
    o.before(backup);
    if (o.platform !== "win32") {
      try {
        linkSync(o.exe, backup);
      } catch {
        copyFileSync(o.exe, backup); // a disk without hard links
      }
    }
    moveOver(fresh, o.exe, backup, o.platform);
  } finally {
    rmSync(fresh, { force: true });
  }
}

/** Puts the old app back. */
export function restore(backup: string, exe: string, platform: NodeJS.Platform): void {
  moveOver(backup, exe, beside(exe, "old"), platform);
}

/** Removes what earlier updates left beside `exe`, bar `keep`. What still runs stays for later. */
export function clearBeside(exe: string, keep?: string): void {
  let names: string[];
  try {
    names = readdirSync(dirname(exe));
  } catch {
    return;
  }
  const prefix = `.${basename(exe)}.`;
  for (const name of names) {
    if (!name.startsWith(prefix) || !/^(old|new)-\d+$/.test(name.slice(prefix.length))) continue;
    const path = join(dirname(exe), name);
    if (path === keep) continue;
    try {
      rmSync(path, { force: true });
    } catch {
      // Windows, while it runs
    }
  }
}
