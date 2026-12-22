/**
 * A project's open loops: `<root>/.rig/open-loops.md`, written only by Rig at a Claude
 * session's turn end. The user ticks a line to close it; Rig drops it and never adds it back.
 * Reads never throw; hand-edited lines Rig doesn't know are ignored.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalise } from "../state/recap.ts";
import { projectDir } from "./project-dir.ts";

/** Most sessions the file keeps (only sessions that still have loops count). */
export const MAX_SESSIONS = 5;
/** Most closed entries the file keeps, newest last. */
export const MAX_CLOSED = 200;

const TITLE = "# Open loops";
const NOTE =
  "<!-- Written by Rig. Tick a line to close it ([x]); Rig drops it on the next write and never adds it back. -->";

export interface OpenLoop {
  text: string;
  done: boolean;
}

export interface OpenLoopsSession {
  id: string;
  at: number;
  heading: string;
  loops: OpenLoop[];
}

export interface OpenLoopsFile {
  /** Newest `at` first. */
  sessions: OpenLoopsSession[];
  /** Normalised texts of ticked loops, newest last. */
  closed: string[];
}

export interface OpenLoopsUpdate {
  sessionId: string;
  at: number;
  heading: string;
  loops: string[];
}

export function openLoopsPath(root: string): string {
  return join(projectDir(root), "open-loops.md");
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

const HEADING = /^## (.*?)(?: · \d{4}-\d{2}-\d{2})?$/;
const SESSION = /^<!-- session: (\S+) at: (\d+) -->$/;
const LOOP = /^- \[([ xX])\] (\S.*)$/;
const CLOSED = /^<!-- closed: (.*) -->$/;

function parseClosed(json: string): string[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/** Never throws. A section counts only from its session line; loops outside one are ignored. */
export function parseOpenLoops(text: string): OpenLoopsFile {
  const sessions: OpenLoopsSession[] = [];
  let closed: string[] = [];
  let heading = "";
  let current: OpenLoopsSession | undefined;
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    const h = HEADING.exec(line);
    if (h) {
      heading = (h[1] ?? "").trim();
      current = undefined;
      continue;
    }
    const s = SESSION.exec(line);
    if (s) {
      current = { id: s[1] ?? "", at: Number(s[2]), heading, loops: [] };
      sessions.push(current);
      continue;
    }
    const l = LOOP.exec(line);
    if (l) {
      current?.loops.push({ text: (l[2] ?? "").trim(), done: l[1] !== " " });
      continue;
    }
    const c = CLOSED.exec(line);
    if (c) closed = parseClosed(c[1] ?? "");
  }
  return { sessions, closed };
}

/**
 * Ticked lines anywhere move into `closed` and are dropped; the update replaces its session's
 * loops (minus anything closed); sessions with no loops left go, then the newest few are kept.
 */
export function mergeOpenLoops(parsed: OpenLoopsFile, update: OpenLoopsUpdate): OpenLoopsFile {
  const closed = [...parsed.closed];
  const close = (key: string) => {
    const at = closed.indexOf(key);
    if (at !== -1) closed.splice(at, 1);
    closed.push(key);
  };
  for (const session of parsed.sessions) {
    for (const loop of session.loops) if (loop.done) close(normalise(loop.text));
  }
  const shut = new Set(closed);
  const keep = (texts: string[]): OpenLoop[] => {
    const seen = new Set<string>();
    const out: OpenLoop[] = [];
    for (const text of texts) {
      const line = oneLine(text);
      const key = normalise(line);
      if (key === "" || shut.has(key) || seen.has(key)) continue;
      seen.add(key);
      out.push({ text: line, done: false });
    }
    return out;
  };
  const sessions: OpenLoopsSession[] = parsed.sessions
    .filter((s) => s.id !== update.sessionId)
    .map((s) => ({ ...s, loops: keep(s.loops.filter((l) => !l.done).map((l) => l.text)) }));
  sessions.push({
    id: update.sessionId,
    at: update.at,
    heading: oneLine(update.heading),
    loops: keep(update.loops),
  });
  return {
    sessions: sessions
      .filter((s) => s.loops.length > 0)
      .sort((a, b) => b.at - a.at)
      .slice(0, MAX_SESSIONS),
    closed: closed.slice(-MAX_CLOSED),
  };
}

const pad = (n: number) => String(n).padStart(2, "0");
const localDate = (at: number) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export function formatOpenLoops(file: OpenLoopsFile): string {
  const lines = [TITLE, "", NOTE, ""];
  for (const s of file.sessions) {
    lines.push(`## ${s.heading} · ${localDate(s.at)}`, `<!-- session: ${s.id} at: ${s.at} -->`);
    for (const loop of s.loops) lines.push(`- [${loop.done ? "x" : " "}] ${loop.text}`);
    lines.push("");
  }
  // `>` escaped so a closed text holding `-->` can't end the comment early.
  lines.push(`<!-- closed: ${JSON.stringify(file.closed).replace(/>/g, "\\u003e")} -->`, "");
  return lines.join("\n");
}

type Read = (path: string) => string;
const readUtf8: Read = (path) => readFileSync(path, "utf8");

function readText(path: string): string | undefined {
  try {
    return readUtf8(path);
  } catch {
    return undefined;
  }
}

/** The file's text, or undefined when it does not exist. Any other read error throws. */
function readExisting(path: string, read: Read): string | undefined {
  try {
    return read(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * Re-reads the file (another Rig window may have written), merges `update` and renames a temp
 * file over it, only when the text changes. Empty loops for a session with no section write
 * nothing. A file that exists but can't be read is never overwritten. Never throws: returns a
 * warning instead.
 */
export function writeOpenLoops(
  root: string,
  update: OpenLoopsUpdate,
  opts: { read?: Read } = {},
): string | undefined {
  try {
    const path = openLoopsPath(root);
    const before = readExisting(path, opts.read ?? readUtf8);
    const parsed = parseOpenLoops(before ?? "");
    if (update.loops.length === 0 && !parsed.sessions.some((s) => s.id === update.sessionId)) {
      return undefined;
    }
    const text = formatOpenLoops(mergeOpenLoops(parsed, update));
    if (text === before) return undefined;
    mkdirSync(projectDir(root), { recursive: true });
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, text);
    renameSync(temp, path);
    return undefined;
  } catch (error) {
    return `open-loops.md: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** For the start screen: unticked loops, newest session first, in file order. Never throws. */
export function readOpenLoops(root: string): string[] {
  const { sessions } = parseOpenLoops(readText(openLoopsPath(root)) ?? "");
  return [...sessions]
    .sort((a, b) => b.at - a.at)
    .flatMap((s) => s.loops.filter((l) => !l.done).map((l) => l.text));
}
