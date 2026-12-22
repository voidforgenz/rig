/**
 * Project notes: one markdown file per project holding where things
 * stand, at `<root>/.rig/notes.md`. The user edits it in the /notes window, Claude with its
 * file tools; Rig watches it for the NOTES panel section and gives it to Claude at session start.
 */

import { mkdirSync, readFileSync, renameSync, statSync, watch, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Notes } from "../state/notes.ts";
import { projectDir } from "./project-dir.ts";

const FILE = "notes.md";
/** Characters of notes put in the system prompt; past this Claude reads the file. */
export const NOTES_CAP = 8000;

/** Every non-alphanumeric becomes `-`, the scheme `~/.claude/projects` uses. */
export function projectSlug(root: string): string {
  return root.replace(/[^A-Za-z0-9]/g, "-");
}

export function notesPath(root: string): string {
  return join(projectDir(root), FILE);
}

/** A missing file is empty notes; any other read error throws. */
export function readNotes(path: string): Notes {
  try {
    const text = readFileSync(path, "utf8");
    return { text, editedAt: statSync(path).mtimeMs };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { text: "" };
    throw error;
  }
}

/** Writes a temp file and renames it over the notes, so no reader sees half a file. */
export function saveNotes(path: string, text: string): Notes {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, path);
  return readNotes(path);
}

/** The system-prompt append that hands Claude the notes and asks it to keep them current. */
export function notesInstruction(path: string, text: string): string {
  const lines = [
    `Project notes: ${path}`,
    "This file records where things stand in this project, across sessions: what is done, what is next, what is blocked. When you finish or pause a piece of work, or when asked, update it in place. Keep it short.",
  ];
  if (text.trim() === "") {
    lines.push("The file is empty.");
  } else {
    const cut = text.length > NOTES_CAP;
    lines.push("Current notes:", cut ? text.slice(0, NOTES_CAP) : text.trimEnd());
    if (cut) lines.push(`[Cut at ${NOTES_CAP} characters; read the full file.]`);
  }
  return lines.join("\n\n");
}

type WatchDir = (dir: string, listener: (file: string | null) => void) => { close(): void };

const watchDir: WatchDir = (dir, listener) => watch(dir, (_event, file) => listener(file));

export interface NotesWatch {
  stop(): void;
}

/**
 * Watches the notes' folder, not the file: an atomic save (rename) ends a watch on the old file
 * on macOS. Events are debounced, and a poll every `intervalMs` (0 = off) catches anything the
 * watcher misses. `onChange` hears only real changes from the baseline read at start.
 */
export function createNotesWatch(opts: {
  path: string;
  onChange(notes: Notes): void;
  onError?(message: string): void;
  intervalMs: number;
  debounceMs?: number;
  watch?: WatchDir;
  read?: (path: string) => Notes;
}): NotesWatch {
  const read = opts.read ?? readNotes;
  const key = (n: Notes) => `${n.editedAt ?? ""}\0${n.text}`;
  const report = (error: unknown) =>
    opts.onError?.(`notes: ${error instanceof Error ? error.message : String(error)}`);
  const readSafe = () => {
    try {
      return read(opts.path);
    } catch (error) {
      report(error);
      return undefined;
    }
  };
  let last = key(readSafe() ?? { text: "" });
  const check = () => {
    const notes = readSafe();
    if (notes === undefined || key(notes) === last) return;
    last = key(notes);
    opts.onChange(notes);
  };

  let pending: ReturnType<typeof setTimeout> | undefined;
  const file = basename(opts.path);
  let watcher: { close(): void } | undefined;
  try {
    const dir = dirname(opts.path);
    mkdirSync(dir, { recursive: true });
    // A null name (some platforms) could be the notes, so it counts.
    watcher = (opts.watch ?? watchDir)(dir, (name) => {
      if (name !== null && name !== file) return;
      clearTimeout(pending);
      pending = setTimeout(check, opts.debounceMs ?? 100);
    });
  } catch (error) {
    report(error);
  }
  const timer = opts.intervalMs > 0 ? setInterval(check, opts.intervalMs) : undefined;
  timer?.unref?.();
  return {
    stop: () => {
      watcher?.close();
      clearTimeout(pending);
      clearInterval(timer);
    },
  };
}
