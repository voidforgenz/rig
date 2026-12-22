/**
 * The one-time move: notes and score used to live in `~/.rig/projects/<slug>/`; they now
 * live in the project's `.rig/`. Run at boot before the notes are read. Two Rig windows may race
 * through it, so a file already gone or already there means the other window moved it.
 */
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { notesPath, projectSlug } from "./notes.ts";
import { projectDir } from "./project-dir.ts";
import { scorePath } from "./score.ts";

/** Where a project's notes and score used to live. */
export function legacyProjectDir(home: string, root: string): string {
  return join(home, "projects", projectSlug(root));
}

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Local date as YYYY-MM-DD. */
function day(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

type Copy = (from: string, to: string, mode: number) => void;

/**
 * Rename, or across volumes copy to a temp file beside `to`, rename it into place only when the
 * copy finished and `to` is still absent, then remove the old one. On any failure the temp file
 * goes and the old one stays, so a half copy never wins the next boot.
 */
function move(
  from: string,
  to: string,
  rename: (from: string, to: string) => void,
  copy: Copy,
): void {
  try {
    rename(from, to);
    return;
  } catch (error) {
    if (code(error) !== "EXDEV") throw error;
  }
  const temp = `${to}.tmp`;
  try {
    copy(from, temp, constants.COPYFILE_EXCL);
    if (existsSync(to)) throw Object.assign(new Error(`${to} already exists`), { code: "EEXIST" });
    renameSync(temp, to);
  } catch (error) {
    // Also clears a stale temp file from a crashed copy. If another window was mid-copy, its
    // rename then fails ENOENT and the old file stays for the next boot: nothing is lost.
    rmSync(temp, { force: true });
    throw error;
  }
  unlinkSync(from);
}

/**
 * Moves `notes.md` and `score.json` from the old folder to `.rig/` when only the old one exists.
 * When both exist, both stay and a warning says so. After a move, a README in the old folder
 * (only if absent) says where they went. Returns warnings; never throws.
 */
export function migrateProjectFiles(
  home: string,
  root: string,
  opts: { rename?: (from: string, to: string) => void; copy?: Copy; now?: Date } = {},
): string[] {
  const rename = opts.rename ?? renameSync;
  const copy = opts.copy ?? copyFileSync;
  const old = legacyProjectDir(home, root);
  const warnings: string[] = [];
  let moved = false;
  for (const [name, to] of [
    ["notes.md", notesPath(root)],
    ["score.json", scorePath(root)],
  ] as const) {
    const from = join(old, name);
    try {
      if (!existsSync(from)) continue;
      if (existsSync(to)) {
        warnings.push(`${name}: both ${from} and ${to} exist; Rig uses ${to} and moved neither`);
        continue;
      }
      mkdirSync(dirname(to), { recursive: true });
      move(from, to, rename, copy);
      moved = true;
    } catch (error) {
      if (code(error) === "ENOENT" || code(error) === "EEXIST") continue;
      warnings.push(`moving ${from}: ${message(error)}`);
    }
  }
  if (moved) {
    const readme = `Rig moved this project's notes and score to ${projectDir(root)}/ on ${day(opts.now ?? new Date())}.\n`;
    try {
      writeFileSync(join(old, "README.md"), readme, { flag: "wx" });
    } catch (error) {
      if (code(error) !== "EEXIST")
        warnings.push(`writing ${join(old, "README.md")}: ${message(error)}`);
    }
  }
  return warnings;
}
