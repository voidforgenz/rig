/** The project's `.rig/` folder: set up, then its notes and open loops, read live. */
import { type Accessor, createSignal } from "solid-js";
import { migrateProjectFiles } from "../persist/migrate.ts";
import {
  createNotesWatch,
  notesInstruction,
  notesPath,
  readNotes,
  saveNotes as writeNotes,
} from "../persist/notes.ts";
import { openLoopsPath, readOpenLoops } from "../persist/open-loops.ts";
import { ensureProjectDir, isRigHome } from "../persist/project-dir.ts";
import type { Notes } from "../state/notes.ts";

/** Backs up the notes folder watch. */
const NOTES_POLL_MS = 10_000;

export interface ProjectFiles {
  notes: Accessor<Notes>;
  /** Unticked open loops, for the start screen. */
  loops: Accessor<string[]>;
  /** Throws when the file can't be written. */
  saveNotes(text: string): void;
  /** The notes as extra system-prompt text. */
  instruction(): string;
  stop(): void;
}

export function openProjectFiles(opts: {
  home: string;
  projectRoot: string;
  warn(message: string): void;
  /** Tests wrap the watcher to see it stop on quit. */
  watchNotes?: typeof createNotesWatch | undefined;
}): ProjectFiles {
  const { home, projectRoot, warn } = opts;
  // The gitignore comes first so moved notes never sit un-ignored in the repo; without it, no move.
  // Started in ~ with the default home, `.rig/` is Rig's home: nothing to set up or move.
  try {
    if (!isRigHome(projectRoot, home)) {
      ensureProjectDir(projectRoot);
      for (const warning of migrateProjectFiles(home, projectRoot)) warn(warning);
    }
  } catch (error) {
    warn(
      `.rig: ${error instanceof Error ? error.message : error}; notes and score not moved this run`,
    );
  }
  const notesFile = notesPath(projectRoot);
  let initialNotes: Notes = { text: "" };
  try {
    initialNotes = readNotes(notesFile);
  } catch (error) {
    warn(`notes: ${error instanceof Error ? error.message : error}`);
  }
  const [notes, setNotes] = createSignal<Notes>(initialNotes);
  const notesWatch = (opts.watchNotes ?? createNotesWatch)({
    path: notesFile,
    onChange: setNotes,
    onError: warn,
    intervalMs: NOTES_POLL_MS,
  });
  // The start screen's loops: re-read whenever Rig writes open-loops.md.
  const loopsFile = openLoopsPath(projectRoot);
  const [loops, setLoops] = createSignal<string[]>(readOpenLoops(projectRoot));
  const loopsWatch = createNotesWatch({
    path: loopsFile,
    onChange: () => setLoops(readOpenLoops(projectRoot)),
    onError: warn,
    intervalMs: NOTES_POLL_MS,
  });
  return {
    notes,
    loops,
    saveNotes: (text) => void setNotes(writeNotes(notesFile, text)),
    instruction: () => notesInstruction(notesFile, notes().text),
    stop() {
      notesWatch.stop();
      loopsWatch.stop();
    },
  };
}
