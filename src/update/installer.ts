/**
 * The supervisor's half of an update. Before it starts Rig it puts a downloaded version in place, if
 * no other Rig is open. A new version is on trial until it has drawn its first screen
 * (`endTrial`): one that ends with an error before that is replaced by the old one and not retried.
 *
 * The supervisor stays the old version until the user quits, so what it and the Rig it starts tell
 * each other must keep working across versions: exit code 75 and the reload file, `RIG_UPDATE_NOTE`,
 * and `updates/state.json`.
 */
import { existsSync } from "node:fs";
import {
  clearStaged,
  noteRunning,
  othersRunning,
  readRecord,
  readStaged,
  realExe,
  type Trial,
  writeRecord,
} from "./folder.ts";
import { thisSystem } from "./list.ts";
import type { UpdateMode } from "./mode.ts";
import { NOTE_VAR, noteValue, type UpdateNote } from "./note.ts";
import { canReplace, clearBeside, install, restore } from "./replace.ts";
import { UPDATE_SOURCE } from "./source.ts";

export interface Installer {
  /** Runs before each start of Rig: installs what is waiting. Gives what the new Rig must know. */
  before(): Promise<Record<string, string>>;
  /** Runs after each exit. True when a version on trial was undone, so Rig must be started again. */
  after(code: number): boolean;
  stop(): void;
}

/**
 * The user or the system ended Rig: nothing is wrong with the version. HUP, INT, QUIT, TERM and
 * BREAK, then Windows' own status for Ctrl+C and a closed console. Not KILL (137): that is how macOS
 * ends an app whose signature is broken.
 */
const ENDED = [0, 129, 130, 131, 143, 149, 0xc000013a, 0xc000013a - 2 ** 32];

export function createInstaller(o: {
  home: string;
  /** The version of the app at `exe` now. */
  current: string;
  /** Read before each start: `[updates] mode`. */
  mode(): UpdateMode;
  exe?: string;
  publicKey?: string;
  platform?: NodeJS.Platform;
  pid?: number;
}): Installer {
  const { home } = o;
  const platform = o.platform ?? process.platform;
  const pid = o.pid ?? process.pid;
  const publicKey = o.publicKey ?? UPDATE_SOURCE.publicKey;
  // Read once: on Linux a moved app's own path follows the file.
  const exe = realExe(o.exe ?? process.execPath);
  let installed = o.current;
  let note: UpdateNote | undefined;
  let forget = () => {};
  try {
    forget = noteRunning(home, exe, pid);
  } catch {
    // A home that can't be written to has no downloaded update either.
  }

  /** The trial under way, for this app and version. */
  const trial = (): Trial | undefined => {
    const t = readRecord(home).trial;
    return t?.exe === exe && t.version === installed && existsSync(t.backup) ? t : undefined;
  };

  const installWaiting = async (): Promise<void> => {
    const system = thisSystem();
    const staged = readStaged(home, { publicKey, current: installed, system, platform });
    if (!staged || (staged.by === "auto" && o.mode() !== "auto") || !canReplace(exe)) return;
    const { version } = staged;
    const { bad } = readRecord(home);
    try {
      await install({
        app: staged.app,
        sha256: staged.file.app,
        exe,
        platform,
        before: (backup) =>
          writeRecord(home, { bad, trial: { version, from: installed, exe, backup } }),
      });
      installed = version;
      note = { kind: "updated", version };
    } catch (error) {
      writeRecord(home, { bad, stuck: version });
      const reason = error instanceof Error ? error.message : String(error);
      note = { kind: "failed", version, reason };
    }
    clearStaged(home);
  };

  return {
    async before() {
      try {
        // Another Rig may have put a version on trial that this one, already loaded, knows nothing of.
        if (othersRunning(home, exe, pid) === 0) {
          const waiting = trial();
          const record = readRecord(home);
          // Left by a swap that never happened.
          if (record.trial?.exe === exe && !waiting)
            writeRecord(home, { ...record, trial: undefined });
          clearBeside(exe, waiting?.backup);
          await installWaiting();
        }
      } catch {
        // Whatever goes wrong with an update, Rig starts.
      }
      const env: Record<string, string> = note ? { [NOTE_VAR]: noteValue(note) } : {};
      note = undefined;
      return env;
    },
    after(code) {
      try {
        const t = trial();
        if (!t && othersRunning(home, exe, pid) === 0) clearBeside(exe);
        if (!t || ENDED.includes(code)) return false;
        restore(t.backup, exe, platform);
        writeRecord(home, { bad: [...new Set([...readRecord(home).bad, t.version])] });
        installed = t.from;
        note = { kind: "undone", version: t.version };
        return true;
      } catch {
        return false;
      }
    },
    stop: () => forget(),
  };
}
