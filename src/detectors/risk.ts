/**
 * Risk rules: pure and synchronous over tool-call events. Flags are informational;
 * Rig never blocks or approves anything. The rules and lists are Rig's own.
 */
import { basename, isHomePath, isWithin, nodePath, splitPath } from "../platform/paths.ts";
import type { RigEvent } from "../state/events.ts";
import { type SimpleCommand, splitCommands, type Word } from "./shell.ts";
import { commandOf, mergeFacts, type ToolFacts, writesOf } from "./tools.ts";

export type RiskRule = "destructive" | "outside_cwd" | "critical" | "manifest";

export interface RiskFlag {
  /** `<toolCallId>:<rule>`: one flag per rule per tool call. */
  id: string;
  rule: RiskRule;
  label: string;
  /** The command, or the path (relative to cwd when inside it). */
  subject: string;
  /** destructive only: the part of the command that matched (`rm -rf junk`, `DROP TABLE users`). */
  part?: string;
  /** The main session, or a subagent's child session. */
  sessionId: string;
  toolCallId: string;
  seq: number;
  at: number;
}

export interface RiskConfig {
  cwd: string;
  home: string;
  platform?: NodeJS.Platform;
}

export interface RiskState {
  /** Oldest first. */
  flags: RiskFlag[];
  /** Tool fields so far, by toolCallId: rawInput can arrive in a later update. */
  tools: Record<string, ToolFacts>;
}

export function initialRisk(): RiskState {
  return { flags: [], tools: {} };
}

export function reduceRisk(state: RiskState, event: RigEvent, config: RiskConfig): RiskState {
  if (event.type === "session_reset") return initialRisk();
  if (event.type !== "tool_call" && event.type !== "tool_call_update") return state;

  const facts = mergeFacts(state.tools[event.toolCallId], event);
  const tools = { ...state.tools, [event.toolCallId]: facts };
  const raised = new Set(state.flags.map((f) => f.id));
  const added: RiskFlag[] = [];
  const raise = (rule: RiskRule, label: string, subject: string, part?: string) => {
    const id = `${event.toolCallId}:${rule}`;
    if (raised.has(id)) return;
    raised.add(id);
    added.push({
      id,
      rule,
      label,
      subject,
      ...(part === undefined ? {} : { part }),
      sessionId: event.sessionId,
      toolCallId: event.toolCallId,
      seq: event.seq,
      at: event.at,
    });
  };

  const command = commandOf(facts);
  const destructive = command === undefined ? undefined : destructiveMatch(command);
  if (command !== undefined && destructive) {
    raise("destructive", destructive.label, command, destructive.part);
  }

  for (const write of writesOf(facts)) {
    const shown = displayPath(write.path, config);
    if (isOutsideCwd(write.path, config)) raise("outside_cwd", "outside cwd", shown);
    const critical =
      criticalPath(shown, config.platform) ??
      (write.text === undefined ? undefined : criticalKeyword(write.text));
    if (critical) raise("critical", `critical: ${critical}`, shown);
    if (isManifest(write.path, config.platform)) raise("manifest", "manifest", shown);
  }

  return { flags: added.length ? [...state.flags, ...added] : state.flags, tools };
}

// --- destructive shell ---

const SQL_CLIENTS = new Set([
  "psql",
  "mysql",
  "mariadb",
  "sqlite3",
  "sqlcmd",
  "duckdb",
  "clickhouse-client",
]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);
const FETCHERS = new Set(["curl", "wget"]);
/** git options that take the next word as their value. */
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);

/** The rule a shell command breaks, e.g. `rm -rf`; text inside quotes never counts. */
export function destructiveCommand(command: string): string | undefined {
  return destructiveMatch(command)?.label;
}

/** The rule a shell command breaks and the part of it that matched, e.g. `rm -rf junk`. */
export function destructiveMatch(command: string): { label: string; part: string } | undefined {
  const commands = splitCommands(command);
  for (const [i, cmd] of commands.entries()) {
    const simple = simpleRule(cmd);
    if (simple) return { label: simple, part: rawText(cmd) };
    const next = commands[i + 1];
    const piped = pipeRule(cmd, next);
    if (piped && next) return { label: piped, part: `${rawText(cmd)} | ${rawText(next)}` };
  }
  return sqlRule(commands);
}

function rawText(cmd: SimpleCommand): string {
  return cmd.words.map((w) => w.raw).join(" ");
}

function simpleRule(cmd: SimpleCommand): string | undefined {
  const [head, ...rest] = cmd.words.map((w) => w.bare);
  if (head === undefined) return undefined;
  if (head === "rm") {
    const recursive = hasFlag(rest, ["r", "R"], "--recursive");
    return recursive && hasFlag(rest, ["f"], "--force") ? "rm -rf" : undefined;
  }
  if (head === "git") return gitRule(rest);
  if (head === "chmod") {
    const recursive = hasFlag(rest, ["R"], "--recursive");
    return recursive && rest.some((w) => w === "777" || w === "0777") ? "chmod -R 777" : undefined;
  }
  if (head === "dd") return rest.some((w) => w.startsWith("of=")) ? "dd of=" : undefined;
  if (head === "mkfs" || head.startsWith("mkfs.")) return "mkfs";
  return undefined;
}

function gitRule(args: string[]): string | undefined {
  let at = 0;
  while (at < args.length && (args[at] as string).startsWith("-")) {
    at += GIT_VALUE_OPTIONS.has(args[at] as string) ? 2 : 1;
  }
  const sub = args[at];
  const rest = args.slice(at + 1);
  switch (sub) {
    case "push": {
      const force = rest.some(
        (w) => w === "--force" || w === "--force-with-lease" || w.startsWith("--force-with-lease="),
      );
      return force || hasFlag(rest, ["f"]) ? "force push" : undefined;
    }
    case "reset":
      return rest.includes("--hard") ? "reset --hard" : undefined;
    case "clean":
      return hasFlag(rest, ["f"], "--force") ? "clean -f" : undefined;
    case "checkout":
      return rest.includes(".") ? "discard changes" : undefined;
    case "restore": {
      const stagedOnly = hasFlag(rest, ["S"], "--staged") && !hasFlag(rest, ["W"], "--worktree");
      return rest.includes(".") && !stagedOnly ? "discard changes" : undefined;
    }
    case "branch":
      return hasFlag(rest, ["D"]) ? "branch -D" : undefined;
    default:
      return undefined;
  }
}

function pipeRule(cmd: SimpleCommand, next: SimpleCommand | undefined): string | undefined {
  const head = cmd.words[0]?.bare;
  const into = next?.piped ? next.words[0]?.bare : undefined;
  return head && into && FETCHERS.has(head) && SHELLS.has(into) ? "curl | sh" : undefined;
}

/** SQL is nearly always quoted, so it counts only when a SQL client runs in the same command. */
function sqlRule(commands: SimpleCommand[]): { label: string; part: string } | undefined {
  if (!commands.some((c) => SQL_CLIENTS.has(c.words[0]?.bare ?? ""))) return undefined;
  const sql = commands.flatMap((c) => c.words.map((w: Word) => w.raw)).join(" ");
  /** The statement from the matched keyword on, e.g. `DROP TABLE users`. */
  const from = (statement: string, at: number) => statement.slice(at).trim();
  for (const statement of sql.split(";")) {
    const drop = /\bdrop\s+(table|database)\b/i.exec(statement);
    if (drop) {
      return {
        label: `DROP ${(drop[1] as string).toUpperCase()}`,
        part: from(statement, drop.index),
      };
    }
    const truncate = /\btruncate\b/i.exec(statement);
    if (truncate) return { label: "TRUNCATE", part: from(statement, truncate.index) };
    const del = /\bdelete\s+from\b/i.exec(statement);
    if (del && !/\bwhere\b/i.test(statement)) {
      return { label: "DELETE without WHERE", part: from(statement, del.index) };
    }
  }
  return undefined;
}

/** A short-flag cluster (`-rf`) containing one of `letters`, or the long flag. */
function hasFlag(words: string[], letters: string[], long?: string): boolean {
  return words.some(
    (w) => w === long || (/^-[A-Za-z]+$/.test(w) && letters.some((l) => w.includes(l))),
  );
}

// --- paths ---

/** Path words that mark a critical area when a word starts with them (`sessions`, `useLogin`). */
const AREA_PREFIXES: Array<[string, string]> = [
  ["session", "session"],
  ["login", "login"],
  ["oauth", "oauth"],
  ["jwt", "jwt"],
  ["payment", "payment"],
  ["billing", "billing"],
  ["stripe", "stripe"],
  ["checkout", "checkout"],
  ["secret", "secret"],
  ["credential", "credentials"],
  ["permission", "permission"],
  ["rbac", "rbac"],
  ["polic", "policy"],
  ["privacy", "privacy"],
  ["audit", "audit"],
  ["gdpr", "gdpr"],
];

/** The critical area a path falls in (auth, payments, secrets and the like), by path pattern. */
export function criticalPath(
  path: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const segments = splitPath(path, platform).filter(Boolean);
  const base = (segments.at(-1) ?? "").toLowerCase();
  if (base.startsWith(".env")) return "env";
  if (segments.slice(0, -1).some((s) => s.toLowerCase() === "migrations")) return "migrations";
  if (base === "schema.prisma") return "schema";
  if (base.endsWith(".sql")) return "sql";
  if (base.endsWith(".pem") || base.endsWith(".key")) return "key file";
  const words = segments.flatMap(pathWords);
  if (words.includes("auth")) return "auth";
  if (words.includes("acl") || words.includes("acls")) return "acl";
  for (const [prefix, label] of AREA_PREFIXES) {
    if (words.some((w) => w.startsWith(prefix))) return label;
  }
  return undefined;
}

/** `useAuth.ts` → use, auth, ts. */
function pathWords(segment: string): string[] {
  return segment
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

const KEYWORDS: Array<[RegExp, (m: RegExpExecArray) => string]> = [
  [/\b(create|alter|drop)\s+table\b/i, (m) => `${(m[1] as string).toUpperCase()} TABLE`],
  [/password/i, () => "password"],
  [/api[_-]?key/i, () => "api_key"],
  [/private[_-]?key/i, () => "private_key"],
  [/secret/i, () => "secret"],
];

/** A critical keyword in text an edit writes. */
export function criticalKeyword(text: string): string | undefined {
  for (const [pattern, label] of KEYWORDS) {
    const m = pattern.exec(text);
    if (m) return label(m);
  }
  return undefined;
}

const MANIFESTS = new Set([
  "package.json",
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "yarn.lock",
  "deno.json",
  "deno.lock",
  "cargo.toml",
  "cargo.lock",
  "go.mod",
  "go.sum",
  "pyproject.toml",
  "poetry.lock",
  "uv.lock",
  "pipfile",
  "pipfile.lock",
  "gemfile",
  "gemfile.lock",
  "composer.json",
  "composer.lock",
]);

export function isManifest(path: string, platform: NodeJS.Platform = process.platform): boolean {
  const base = basename(path, platform).toLowerCase();
  return MANIFESTS.has(base) || /^requirements.*\.txt$/.test(base);
}

function absolute(path: string, config: RiskConfig): string {
  const { isAbsolute, resolve } = nodePath(config.platform);
  if (isHomePath(path, config.platform)) return resolve(config.home, path.slice(2));
  return isAbsolute(path) ? resolve(path) : resolve(config.cwd, path);
}

/** Writes outside the session's cwd; Claude Code's own plan files are expected. */
export function isOutsideCwd(path: string, config: RiskConfig): boolean {
  const { resolve } = nodePath(config.platform);
  const abs = absolute(path, config);
  if (isWithin(abs, resolve(config.home, ".claude/plans"), config.platform)) return false;
  return !isWithin(abs, resolve(config.cwd), config.platform);
}

/** Relative to cwd when inside it, else absolute. */
export function displayPath(path: string, config: RiskConfig): string {
  const { relative, resolve } = nodePath(config.platform);
  const abs = absolute(path, config);
  const cwd = resolve(config.cwd);
  return isWithin(abs, cwd, config.platform) ? relative(cwd, abs) || "." : abs;
}
