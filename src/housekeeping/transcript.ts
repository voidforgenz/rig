/**
 * Reads what was said in a finished session: the user's and Claude's own words, and short error lines
 * from tools. Thinking, tool input and output, subagents and Claude Code's own notes are left out.
 * Secrets go before anything else is done with the text.
 */
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Period } from "../persist/housekeeping.ts";
import { sanitize, toPlainText } from "../text/sanitize.ts";
import { removeSecrets } from "./secrets.ts";

/** Characters sent. A longer session keeps its start and, mostly, its end. */
const SENT_CHARS = 40_000;
const START_CHARS = 10_000;
/** One message's share: past this it is a pasted file or log. */
const MESSAGE_CHARS = 4_000;
/** Too little was said to learn from. */
const MIN_USER_CHARS = 200;
const MAX_BYTES = 64 * 1024 * 1024;
const ERRORS_PER_RESULT = 3;
const ERROR_CHARS = 200;
/** Work done before the screen gets a turn. */
const SLICE_MS = 8;

/** The session's file under Claude Code's config folder. */
export function findTranscript(configDir: string, sessionId: string): string | undefined {
  const projects = join(configDir, "projects");
  let folders: string[];
  try {
    folders = readdirSync(projects);
  } catch {
    return undefined;
  }
  for (const folder of folders) {
    const file = join(projects, folder, `${sessionId}.jsonl`);
    if (statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
  }
  return undefined;
}

export interface Transcript {
  /** Ready to send; undefined when there is too little to learn from. */
  text: string | undefined;
  /** The working directory the session started in. */
  cwd: string | undefined;
}

/**
 * Reads what was said in `file` within `periods`; a line that doesn't say when is left out. So is a
 * handoff, on both sides: it sums up a whole session, with what was said outside the periods.
 */
export async function readTranscript(
  file: string,
  periods: readonly Period[],
  handoff: {
    /** Rig's own request for a handoff text, which is answered in the session it is about. */
    isRequest?(text: string): boolean;
    /** This session began with a handoff text as its first prompt. */
    first?: boolean;
  } = {},
): Promise<Transcript> {
  if (statSync(file).size > MAX_BYTES) return { text: undefined, cwd: undefined };
  const raw = await Bun.file(file).text();
  const within = (at: number) => periods.some((p) => at >= p.from && at <= p.to);
  const said: string[] = [];
  let userChars = 0;
  let skipPrompt = handoff.first === true;
  /** From Rig's request for a handoff text to the user's next prompt. */
  let drafting = false;
  let cwd: string | undefined;
  let sliceStart = performance.now();
  for (const line of raw.split("\n")) {
    if (performance.now() - sliceStart > SLICE_MS) {
      await Bun.sleep(0);
      sliceStart = performance.now();
    }
    const entry = parseLine(line);
    if (!entry) continue;
    if (typeof entry.cwd === "string") cwd ??= entry.cwd;
    if (entry.isMeta || entry.isSidechain || entry.isCompactSummary) continue;
    if (entry.type !== "user" && entry.type !== "assistant") continue;
    const { text, errors } = parts(entry.message?.content);
    if (entry.type === "user" && text.replace(ADDED, "").trim() !== "") {
      drafting = handoff.isRequest?.(text.trim()) ?? false;
      if (skipPrompt) {
        skipPrompt = false;
        continue;
      }
    }
    if (drafting) continue;
    if (typeof entry.timestamp !== "string" || !within(Date.parse(entry.timestamp))) continue;
    const words = clean(text);
    if (words !== "") {
      if (entry.type === "user") userChars += words.length;
      said.push(`${entry.type === "user" ? "USER" : "CLAUDE"}: ${words}`);
    }
    for (const error of errors) said.push(`TOOL ERROR: ${error}`);
  }
  return {
    text: userChars < MIN_USER_CHARS ? undefined : shorten(said.join("\n\n")),
    cwd,
  };
}

interface Entry {
  type?: unknown;
  timestamp?: unknown;
  cwd?: unknown;
  isMeta?: unknown;
  isSidechain?: unknown;
  isCompactSummary?: unknown;
  message?: { content?: unknown };
}

function parseLine(line: string): Entry | undefined {
  if (line === "") return undefined;
  try {
    const parsed: unknown = JSON.parse(line);
    return typeof parsed === "object" && parsed !== null ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function parts(content: unknown): { text: string; errors: string[] } {
  if (typeof content === "string") return { text: content, errors: [] };
  if (!Array.isArray(content)) return { text: "", errors: [] };
  const texts: string[] = [];
  const errors: string[] = [];
  for (const block of content) {
    if (block?.type === "text" && typeof block.text === "string") texts.push(block.text);
    if (block?.type === "tool_result" && block.is_error === true) {
      const inner = Array.isArray(block.content)
        ? block.content.map((b: { text?: unknown }) => (typeof b?.text === "string" ? b.text : ""))
        : [typeof block.content === "string" ? block.content : ""];
      errors.push(...errorLines(inner.join("\n")));
    }
  }
  return { text: texts.join("\n"), errors };
}

const errorLines = (text: string) =>
  clean(text)
    .split("\n")
    .filter((l) => /\b(?:error|failed|exception|fatal|denied|not found)\b/i.test(l))
    .slice(0, ERRORS_PER_RESULT)
    .map((l) => l.trim().slice(0, ERROR_CHARS));

/** What Claude Code adds to a message: reminders, command names and their output. */
const ADDED =
  /<(system-reminder|command-name|command-message|command-args|local-command-[a-z]+|bash-(?:input|stdout|stderr)|task-notification)>[\s\S]*?(?:<\/\1>|$)/g;

function clean(text: string): string {
  let cut = text.replace(ADDED, "");
  if (cut.length > MESSAGE_CHARS) {
    // At a space, so a key isn't cut in two and missed.
    const end = Math.max(cut.lastIndexOf(" ", MESSAGE_CHARS), cut.lastIndexOf("\n", MESSAGE_CHARS));
    cut = `${cut.slice(0, Math.max(0, end))} […]`;
  }
  return removeSecrets(toPlainText(sanitize(cut))).trim();
}

function shorten(text: string): string {
  if (text.length <= SENT_CHARS) return text;
  return `${text.slice(0, START_CHARS)}\n\n[… middle of the session left out …]\n\n${text.slice(START_CHARS - SENT_CHARS)}`;
}
