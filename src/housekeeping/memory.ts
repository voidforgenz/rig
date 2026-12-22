/**
 * Claude Code's memory folder for a project: finding it, saving one memory, and taking it back.
 * Nothing here overwrites a memory, and a folder this file isn't sure about is refused.
 *
 * Where it is, from https://code.claude.com/docs/en/memory: `<config>/projects/<project>/memory/`,
 * shared by a repository's worktrees and subfolders. How `<project>` is spelled is not documented, so
 * `memoryFolder` first checks its spelling against the folder Claude Code made for the session.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { MemoryText } from "../persist/housekeeping.ts";
import { writeAtomic } from "../persist/runs.ts";
import { errorCode } from "./error.ts";

/** A memory as written, so it can be taken back exactly. */
export interface SavedMemory {
  file: string;
  text: string;
  line: string;
}

export type Folder = { ok: true; dir: string } | { ok: false; reason: string };

/** Claude Code reads this much of the index at session start; a line past it does nothing. */
const INDEX_LINES = 200;
const INDEX_BYTES = 25_000;

/** `/Users/me/my_app` as Claude Code names its folder: `-Users-me-my-app`. */
export const projectFolderName = (path: string) => path.replace(/[^A-Za-z0-9]/g, "-");

export function memoryFolder(opts: {
  /** Claude Code's config folder. */
  configDir: string;
  env: Record<string, string | undefined>;
  /** The repository's main worktree, or the working directory outside a repository. */
  projectRoot: string;
  /** A session's file and the working directory it names. */
  session: { file: string; cwd: string };
}): Folder {
  const { configDir, env, projectRoot, session } = opts;
  if (/^(1|true|yes|on)$/i.test(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY ?? "")) return OFF;
  for (const file of [
    join(configDir, "settings.json"),
    join(projectRoot, ".claude", "settings.json"),
    join(projectRoot, ".claude", "settings.local.json"),
    // A linked worktree has its own.
    join(session.cwd, ".claude", "settings.json"),
    join(session.cwd, ".claude", "settings.local.json"),
    join(MANAGED[process.platform] ?? "/etc/claude-code", "managed-settings.json"),
  ]) {
    const settings = readSettings(file);
    if (settings.autoMemoryEnabled === false) return OFF;
    // The docs don't say whether the folder named is used as is or gets one folder per project.
    if (settings.autoMemoryDirectory !== undefined) {
      return { ok: false, reason: "autoMemoryDirectory is set, and Rig can't use a moved folder" };
    }
  }
  const projects = join(configDir, "projects");
  if (env.CLAUDE_CODE_PROJECT_DIR_NAME) {
    return { ok: false, reason: "CLAUDE_CODE_PROJECT_DIR_NAME is set, and Rig can't use it" };
  }
  if (basename(dirname(session.file)) !== projectFolderName(session.cwd)) {
    return { ok: false, reason: "Rig doesn't recognise how Claude Code names its folders" };
  }
  return { ok: true, dir: join(projects, projectFolderName(projectRoot), "memory") };
}

/** Where a company's settings are, from https://code.claude.com/docs/en/managed-settings. */
const MANAGED: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "/Library/Application Support/ClaudeCode",
  win32: "C:\\Program Files\\ClaudeCode",
};

const OFF: Folder = { ok: false, reason: "Claude Code's auto memory is off" };

function readSettings(file: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return typeof parsed === "object" && parsed !== null ? { ...parsed } : {};
  } catch {
    return {};
  }
}

/**
 * Safe as a file name everywhere. `memory.md` is the index itself where case doesn't matter, and
 * Windows keeps the device names for itself.
 */
export const isMemoryName = (name: string) =>
  /^[a-z0-9][a-z0-9-]{0,59}$/.test(name) && !/^(?:memory|con|prn|aux|nul|com\d|lpt\d)$/.test(name);

const indexPath = (dir: string) => join(dir, "MEMORY.md");

/** The memory index, empty when there is none. */
export function readIndex(dir: string): string {
  try {
    return readFileSync(indexPath(dir), "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return "";
    throw error;
  }
}

export const memoryExists = (dir: string, name: string) => existsSync(join(dir, `${name}.md`));

/** Writes through a link, so a linked index stays one. */
function writeIndex(dir: string, text: string): void {
  const path = indexPath(dir);
  writeAtomic(existsSync(path) ? realpathSync(path) : path, text);
}

/** Saves a new memory and its line in the index. Throws, with nothing left behind, when it can't. */
export function saveMemory(dir: string, memory: MemoryText): SavedMemory {
  const { name, type, description, body } = memory;
  if (!isMemoryName(name)) throw new Error("that isn't a usable memory name");
  const oneLine = description.replace(/\s+/g, " ").trim();
  // A JSON string is also a YAML one, so no text can end the field early.
  const text = `---\nname: ${name}\ndescription: ${JSON.stringify(oneLine)}\nmetadata:\n  type: ${type}\n---\n\n${body.trim()}\n`;
  const line = `- [${name}](${name}.md): ${oneLine}`;
  const index = readIndex(dir);
  const next = `${index}${index === "" || index.endsWith("\n") ? "" : "\n"}${line}\n`;
  if (next.split("\n").length - 1 > INDEX_LINES || Buffer.byteLength(next) > INDEX_BYTES) {
    throw new Error("Claude's memory index (MEMORY.md) is full; shorten it first");
  }
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.md`);
  try {
    writeFileSync(file, text, { flag: "wx" });
  } catch (error) {
    if (errorCode(error) === "EEXIST") throw new Error(`a memory named ${name} already exists`);
    throw error;
  }
  try {
    writeIndex(dir, next);
  } catch (error) {
    unlinkSync(file);
    throw error;
  }
  return { file, text, line };
}

/** Takes a saved memory back out. Throws when it was changed or removed since. */
export function undoMemory(saved: SavedMemory): void {
  let now: string | undefined;
  try {
    now = readFileSync(saved.file, "utf8");
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  if (now !== saved.text) throw new Error("that memory was changed since, so Rig left it");
  const dir = dirname(saved.file);
  const index = readIndex(dir);
  const lines = index.split("\n");
  const at = lines.lastIndexOf(saved.line);
  if (at !== -1) {
    lines.splice(at, 1);
    const rest = lines.join("\n");
    if (rest === "") unlinkSync(indexPath(dir));
    else writeIndex(dir, rest);
  }
  try {
    unlinkSync(saved.file);
  } catch (error) {
    // The memory is still there, so its line is too.
    if (at !== -1) writeIndex(dir, index);
    throw error;
  }
}
