/**
 * Redacted mode's masking core. Pure: no UI, no I/O.
 * Masked text becomes `█`, one per terminal cell, so layout and clipping never shift. Rule order:
 * secrets, then one combined pass over URLs (dictionary words only), toolPaths, absolute and home
 * paths, relative paths and known file names (`work`), dictionary words and UUIDs. Masking is
 * idempotent: masking masked text changes nothing. On Windows `\` separates too, drive (`C:\`) and
 * UNC (`\\server\share`) paths are absolute, and the home folder matches whatever its case.
 */
import {
  basename,
  dirPrefixLength,
  isAbsolutePath,
  isHomePath,
  isWithin,
} from "../platform/paths.ts";

export type Switch = "me" | "project" | "secrets" | "work";

export const SWITCHES: readonly Switch[] = ["me", "project", "secrets", "work"];

export interface RedactState {
  on: boolean;
  switches: Switch[];
}

export const PRESETS: { readonly default: readonly Switch[]; readonly strict: readonly Switch[] } =
  {
    default: ["me"],
    strict: ["me", "project", "secrets", "work"],
  };

export interface Dictionary {
  home?: string;
  username?: string;
  hostnames: string[];
  gitName?: string;
  gitEmail?: string;
  projectRoot?: string;
  projectNames: string[];
  branches: string[];
  remoteNames: string[];
  sessionIds: string[];
  toolPaths: string[];
}

export function emptyDictionary(): Dictionary {
  return {
    hostnames: [],
    projectNames: [],
    branches: [],
    remoteNames: [],
    sessionIds: [],
    toolPaths: [],
  };
}

/** Opaque to callers apart from `version` (fresh per compile) and `active`. */
export interface Policy {
  readonly version: number;
  readonly active: boolean;
}

interface Compiled {
  platform: NodeJS.Platform;
  win: boolean;
  me: boolean;
  project: boolean;
  secrets: boolean;
  work: boolean;
  home?: string;
  root?: string;
  /** Combined single-pass token regex (named groups), or none when only `secrets` is on. */
  tokens?: RegExp;
  /** Dictionary words and UUIDs, for use inside URLs and path segments. */
  inner?: RegExp;
  toolPaths: string[];
}

const BAR = "█";
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
let segmenter: Intl.Segmenter | undefined;

/** One `█` per terminal cell; newlines, carriage returns and tabs are kept. */
export function bars(text: string): string {
  if (PRINTABLE_ASCII.test(text)) return BAR.repeat(text.length);
  segmenter ??= new Intl.Segmenter();
  let out = "";
  for (const { segment } of segmenter.segment(text)) {
    if (segment === "\n" || segment === "\r" || segment === "\r\n" || segment === "\t") {
      out += segment;
    } else {
      out += BAR.repeat(Bun.stringWidth(segment));
    }
  }
  return out;
}

// ---- compile -------------------------------------------------------------------------------

/** Default branch names are never masked. */
const EXEMPT = new Set(["main", "master", "develop", "trunk"]);

// biome-ignore format: a word list
const EXTENSIONS = [
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts", "json", "jsonl", "md", "mdx", "txt",
  "py", "rb", "go", "rs", "java", "kt", "swift", "c", "h", "cc", "cpp", "hpp", "cs", "php",
  "sh", "bash", "zsh", "fish", "yml", "yaml", "toml", "ini", "cfg", "conf", "env", "lock",
  "sql", "html", "htm", "css", "scss", "sass", "less", "vue", "svelte", "astro", "xml", "csv",
  "log", "ex", "exs", "erl", "hs", "lua", "dart", "scala", "clj", "pl", "gradle", "tf", "hcl",
  "proto", "graphql", "gql", "ipynb", "zig", "nix", "svg", "pem", "key",
  "png", "jpg", "jpeg", "gif", "webp", "pdf",
]

/** One path segment character: anything but whitespace, separators, quotes and brackets. */
const P = "[^\\s/\\\\'\"`<>()\\[\\]{}|,;:*?!=&]";
/** A path may not start right after these (letters, digits, path punctuation, bars). */
const NOT_AFTER = "(?<![\\p{L}\\p{N}_.~/\\\\█-])";
/** Word boundaries: letters and digits only, so `acme_web` and `acme-web` both mask `acme`. */
const WB_BEFORE = "(?<![\\p{L}\\p{N}])";
const WB_AFTER = "(?![\\p{L}\\p{N}])";
const UUID =
  "(?<![\\p{L}\\p{N}-])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\\p{L}\\p{N}-])";
/** Tech names that end in `.js` but are not files. */
const NOT_FILES = new Set([
  "node.js",
  "next.js",
  "nuxt.js",
  "vue.js",
  "three.js",
  "express.js",
  "d3.js",
  "deno",
]);

const compiledPolicies = new WeakMap<Policy, Compiled>();
let nextVersion = 1;

export function compilePolicy(
  state: { on: boolean; switches: readonly Switch[] },
  dict: Dictionary,
  platform: NodeJS.Platform = process.platform,
): Policy {
  const on = new Set(state.switches);
  const active = state.on && on.size > 0;
  const policy: Policy = Object.freeze({ version: nextVersion++, active });
  if (!active) return policy;

  const win = platform === "win32";
  const c: Compiled = {
    platform,
    win,
    me: on.has("me"),
    project: on.has("project"),
    secrets: on.has("secrets"),
    work: on.has("work"),
    home: trimSlash(dict.home, win),
    root: trimSlash(dict.projectRoot, win),
    toolPaths: [],
  };

  const words: string[] = [];
  if (c.me) {
    pushAll(words, [dict.username, dict.gitName, dict.gitEmail]);
    // The profile folder keeps the account's first name (`C:\Users\asmith` for login `alice`); a
    // spaced one goes word by word, as the git name does, so a path starting at a part still masks.
    if (c.home) words.push(...basename(c.home, platform).split(/\s+/));
    for (const h of dict.hostnames) pushAll(words, [h, h.split(".")[0]]);
    for (const w of dict.gitName?.split(/\s+/) ?? []) if (w.length >= 3) words.push(w);
    for (const id of dict.sessionIds) pushAll(words, [id, id.slice(0, 8)]);
  }
  if (c.project) {
    pushAll(words, [...dict.projectNames, ...dict.branches, ...dict.remoteNames]);
    if (c.root) words.push(basename(c.root, platform));
  }
  const wordSrc = alternation(
    words.filter((w) => [...w].length >= 3 && !EXEMPT.has(w.toLowerCase())),
  );
  const wordRe = wordSrc ? `${WB_BEFORE}(?:${wordSrc})${WB_AFTER}` : undefined;
  c.toolPaths = dict.toolPaths.filter((p) => p !== "");

  const inner = [wordRe, c.me ? UUID : undefined].filter(Boolean);
  if (inner.length > 0) c.inner = new RegExp(inner.join("|"), "giu");

  // On Windows a run of separators is one: JSON and tool output write `C:\\Users`.
  /** A separator; a segment, spaces allowed when another separator follows (`Client Work/`). */
  const S = win ? "[\\\\/]+" : "\\/";
  /** A trailing separator, or none. */
  const end = win ? "[\\\\/]*" : "\\/?";
  const spaced = `${P}+(?: ${P}+)*(?=${S})`;
  /** What may not follow a tool path or file name. */
  const notAfter = `(?![\\p{L}\\p{N}_/${win ? "\\\\" : ""}-]|\\.\\w)`;
  /** Before the first separator: `~`, and on Windows a drive. */
  const start = win ? "(?:[a-z]:|~)?" : "~?";

  const groups: string[] = [];
  if (c.me || c.project || c.work || wordRe) {
    // On Windows `C://Users` is a drive with doubled separators, not a scheme.
    const drive = win ? "(?![a-z]:\\/\\/)" : "";
    groups.push(`(?<url>\\b${drive}[a-z][a-z0-9+.-]*:\\/\\/[^\\s<>"'\`()\\[\\]{}]+)`);
  }
  if (c.work) {
    const basenames = c.toolPaths
      .map((p) => basename(p, platform))
      .filter((b) => [...b].length >= 3 && !/^\d+$/.test(b));
    const tools = alternation([...c.toolPaths, ...basenames]);
    if (tools) groups.push(`(?<tool>${NOT_AFTER}(?:${tools})${notAfter})`);
  }
  // `abs` lets a space into a folder name only when a separator follows, so a home whose name holds
  // one (`PS C:\Users\Jane Doe>`) is matched as itself, when no name or folder goes on after it.
  if (c.me && c.home && /\s/.test(c.home)) {
    const home = c.home
      .split(win ? /[\\/]+/ : "/")
      .map((s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"))
      .join(S);
    // One separator character, not `S`: a run would be rescanned on every backtrack.
    const sep = win ? "[\\\\/]" : "\\/";
    groups.push(`(?<home>${NOT_AFTER}${home}${end}(?=\\.*(?!${sep}|${P})))`);
  }
  if (c.me || c.project || c.work) {
    groups.push(`(?<abs>${NOT_AFTER}${start}(?:${S}${spaced})*${S}${P}+${end})`);
  }
  if (c.work) {
    groups.push(`(?<rel>${NOT_AFTER}${P}+(?:${S}${P}+)+${end})`);
    groups.push(
      `(?<file>${NOT_AFTER}(?:[\\p{L}\\p{N}_@+-][\\p{L}\\p{N}_.@+-]*\\.(?:${EXTENSIONS.join("|")})` +
        `|\\.[a-z][\\w-]*(?:\\.[\\w-]+)*)${notAfter})`,
    );
  }
  if (wordRe) groups.push(`(?<word>${wordRe})`);
  if (c.me) groups.push(`(?<uuid>${UUID})`);
  if (groups.length > 0) c.tokens = new RegExp(groups.join("|"), "giu");

  compiledPolicies.set(policy, c);
  return policy;
}

function trimSlash(path: string | undefined, win: boolean): string | undefined {
  if (!path) return undefined;
  const trimmed = path.replace(win ? /[\\/]+$/ : /\/+$/, "");
  return trimmed === "" ? undefined : trimmed;
}

function pushAll(into: string[], values: Array<string | undefined>): void {
  for (const v of values) if (v) into.push(v);
}

/** Escaped, de-duplicated (case-insensitively), longest first. */
function alternation(values: readonly string[]): string {
  const unique = new Map<string, string>();
  for (const v of values) if (v !== "") unique.set(v.toLowerCase(), v);
  return [...unique.values()]
    .sort((a, b) => b.length - a.length)
    .map((v) => v.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"))
    .join("|");
}

// ---- cache ---------------------------------------------------------------------------------

const CACHE_LIMIT = 500;
const cache = new Map<string, string>();

function cached(key: string, make: () => string): string {
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const value = make();
  cache.set(key, value);
  if (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return value;
}

/** The compiled rules, or none when the policy masks nothing. */
function rulesFor(policy: Policy, text: string): Compiled | undefined {
  if (!policy.active || text === "") return undefined;
  return compiledPolicies.get(policy);
}

// ---- secrets -------------------------------------------------------------------------------

type Rule = [RegExp, (match: string, ...groups: string[]) => string];

/** `(keep)(mask)` or `(keep)(mask)(tail)`; past the groups `replace` passes the offset. */
const keepMask = (_m: string, keep: string, mask: string, tail: unknown): string =>
  keep + bars(mask) + (typeof tail === "string" ? tail : "");

const SECRET_RULES: Rule[] = [
  [
    /(-----BEGIN [A-Z ]*PRIVATE KEY[A-Z ]*-----)([\s\S]*?)(-----END [A-Z ]*PRIVATE KEY[A-Z ]*-----|$)/g,
    keepMask,
  ],
  [
    // Greedy to the last `@` before the path, so a password holding `@` is barred whole. The user
    // may be empty (`redis://:pw@host`).
    /(:\/\/)([^\s/:@]*:[^\s/]+)(@)/g,
    (_m, keep, creds, at) => `${keep}${(creds ?? "").split(":").map(bars).join(":")}${at}`,
  ],
  [/(?<![\w-])(sk-(?:ant-)?)([A-Za-z0-9_-]{16,})/g, keepMask],
  [/(?<!\w)(gh[pousr]_)([A-Za-z0-9]{20,})/g, keepMask],
  [/(?<!\w)(github_pat_)([A-Za-z0-9_]{20,})/g, keepMask],
  [/(?<![A-Z0-9])(AKIA|ASIA)([A-Z0-9]{16})(?![A-Z0-9])/g, keepMask],
  [/(?<!\w)(xox[abprs]-)([A-Za-z0-9-]{10,})/g, keepMask],
  [/(?<!\w)([Bb]earer\s+)([A-Za-z0-9._~+/=-]{8,})/g, keepMask],
  [/(?<![\w-])(eyJ)([A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*)/g, keepMask],
  // Assignments last, so a value that is itself a known token is barred whole.
  // Quoted values, up to the closing quote (backslash escapes honoured), else to end of line.
  [
    /((?<![\w.-])[\w.-]*(?:key|token|secret|password|passwd)["']?[ \t]*(?:=(?!=)|:(?!:))[ \t]*(["'`]))((?:\\[^\n]?|(?!\2)[^\\\n])*)(\2|(?=\n)|$)/gi,
    (_m, keep, _q, value, close) => `${keep}${bars(value ?? "")}${close}`,
  ],
  // `=` assignments, up to whitespace.
  [
    /((?<![\w.-])[\w.-]*(?:key|token|secret|password|passwd)["']?[ \t]*=(?!=)[ \t]*)([^\s"'`]+)/gi,
    keepMask,
  ],
  // UPPER_CASE names with `:`, up to whitespace.
  [
    /((?<![\w.-])[A-Z0-9_.-]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD)["']?[ \t]*:(?!:)[ \t]*)([^\s"'`]+)/g,
    keepMask,
  ],
  // A config line (`password: x`, `  - api_key: y`): an exact lowercase name at the start of a line,
  // after optional indentation and list marker, masks a value of any length.
  [
    /^([ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?(?:password|passwd|secret|token|[a-z0-9_]*_key)[ \t]*:(?!:)[ \t]*)([^\s"'`]+)/gm,
    keepMask,
  ],
  // Any other `name: value` only when the value is long enough to be a credential.
  [
    /((?<![\w.-])[\w.-]*(?:key|token|secret|password|passwd)["']?[ \t]*:(?!:)[ \t]*)([^\s"'`]{8,})/gi,
    keepMask,
  ],
];

function maskSecrets(text: string): string {
  let out = text;
  for (const [re, fn] of SECRET_RULES) out = out.replace(re, fn as (m: string) => string);
  return out;
}

// ---- paths and words -----------------------------------------------------------------------

function maskWords(c: Compiled, text: string): string {
  return c.inner ? text.replace(c.inner, (m) => bars(m)) : text;
}

/** Under `work`: bars except a leading dot and the last extension. `..` stays. */
function maskName(segment: string): string {
  if (segment === "" || segment === "." || segment === "..") return segment;
  const lead = segment.startsWith(".") ? "." : "";
  const body = segment.slice(lead.length);
  const dot = body.lastIndexOf(".");
  if (dot > 0 && /^[A-Za-z0-9]{1,10}$/.test(body.slice(dot + 1))) {
    return lead + bars(body.slice(0, dot)) + body.slice(dot);
  }
  return lead + bars(body);
}

/** Segments and separators alternate: `a/b\\c` gives `a`, `/`, `b`, `\\`, `c` on Windows. */
function pieces(c: Compiled, path: string): string[] {
  return path.split(c.win ? /([\\/]+)/ : /(\/)/);
}

function maskRelative(c: Compiled, path: string): string {
  return pieces(c, path)
    .map((s, i) => (i % 2 === 1 ? s : c.work ? maskName(s) : maskWords(c, s)))
    .join("");
}

const ALL_BARS = /^█+$/;

function maskAbsolute(c: Compiled, path: string): string {
  const home = c.home;
  let head = "";
  let canonical: string | undefined;
  /** Where the separator after the head sits. */
  let at: number;
  const inHome = c.me && home ? dirPrefixLength(path, home, c.platform) : undefined;
  if (isHomePath(path, c.platform)) {
    head = "~";
    at = 1;
    canonical = home ? home + path.slice(1) : undefined;
  } else if (inHome !== undefined) {
    head = "~";
    at = inHome;
    canonical = path;
  } else {
    // A Windows drive (`C:`) stays as the head.
    if (c.win && /^[A-Za-z]:/.test(path)) head = path.slice(0, 2);
    at = head.length;
    canonical = path;
  }
  // The separator after the head, as written (on Windows, a run of them).
  const lead = c.win ? (/^[\\/]+/.exec(path.slice(at))?.[0] ?? "") : "/";
  const tail = path.slice(at + Math.max(lead.length, 1));
  const parts = tail === "" ? [] : pieces(c, tail);
  const segs = parts.filter((_, i) => i % 2 === 0);
  if (segs.length === 0) return head || path;

  // Segments of the project root that sit after the head.
  let rootCount = -1;
  const root = c.root;
  if (root && canonical && isWithin(canonical, root, c.platform)) {
    const base = head === "~" ? (home ?? "") : head;
    const n = dirPrefixLength(root, base, c.platform);
    const rest =
      n !== undefined && n < root.length
        ? root.slice(n).replace(c.win ? /^[\\/]+/ : /^\//, "")
        : "";
    rootCount = rest === "" ? 0 : pieces(c, rest).filter((_, i) => i % 2 === 0).length;
  }
  const inRoot = rootCount >= 0;
  // Re-masking already masked output must not bar the folders it kept (idempotence).
  const already = segs.some((s) => ALL_BARS.test(s));
  let last = segs.length - 1;
  while (last > 0 && segs[last] === "") last--;

  const out = segs.map((s, i) => {
    if (s === "") return s;
    if (inRoot && i < rootCount) {
      // The project folder is `project`'s; the folders above it describe the machine (`me`).
      if (c.project || (c.me && i < rootCount - 1)) return bars(s);
    } else if (!inRoot && c.me && !already && i < last) {
      return bars(s);
    }
    return c.work ? maskName(s) : maskWords(c, s);
  });
  return (
    head + (lead || "/") + out.map((s, i) => (i === 0 ? s : (parts[2 * i - 1] ?? "/") + s)).join("")
  );
}

/** Sentence punctuation after a path is not part of it. */
function withoutTrailingDots(token: string, mask: (path: string) => string): string {
  const path = token.replace(/\.+$/, "");
  if (path === "" || path === "~") return token;
  return mask(path) + token.slice(path.length);
}

function isAbsolute(c: Compiled, path: string): boolean {
  return isAbsolutePath(path, c.platform) || isHomePath(path, c.platform);
}

function maskPath(c: Compiled, path: string): string {
  return isAbsolute(c, path) ? maskAbsolute(c, path) : maskRelative(c, path);
}

const EXTENSION = /[^./]\.[A-Za-z0-9]{1,10}$/;
const DIGITS = /^\d+$/;

/**
 * A relative token is a path only if its last segment has an extension, it starts
 * with `./` or `../`, or it matches a toolPaths entry. All-digit tokens (dates) never are.
 * On Windows separators are compared as `/`.
 */
function isRelativePath(c: Compiled, token: string): boolean {
  const slashed = (p: string) => (c.win ? p.replace(/[\\/]+/g, "/") : p);
  const path = slashed(token);
  const segs = path.split("/").filter((s) => s !== "");
  if (segs.every((s) => DIGITS.test(s))) return false;
  if (path.startsWith("./") || path.startsWith("../")) return true;
  if (EXTENSION.test(segs[segs.length - 1] ?? "")) return true;
  return c.toolPaths
    .map(slashed)
    .some((e) => e === path || path.endsWith(`/${e}`) || e.endsWith(`/${path}`));
}

function applyRules(c: Compiled, text: string): string {
  let out = c.secrets ? maskSecrets(text) : text;
  if (c.tokens) {
    out = out.replace(c.tokens, (match: string, ...rest: unknown[]) => {
      const g = rest[rest.length - 1] as Record<string, string | undefined>;
      if (g.url !== undefined) {
        // A file: URL's path is a local path, so it takes the path rule.
        const file = /^(file:\/\/)([^/]*)(\/[\s\S]*)$/i.exec(match);
        if (file) {
          const [, scheme = "", host = "", path = ""] = file;
          // On Windows `file:///C:/a` holds the drive path `C:/a`; under home it reads `file://~/`.
          const drive = c.win && /^\/[A-Za-z]:\//.test(path);
          const mask = (p: string) => {
            if (!drive) return maskAbsolute(c, p);
            const masked = maskAbsolute(c, p.slice(1));
            return masked.startsWith("~") ? masked : `/${masked}`;
          };
          return scheme + maskWords(c, host) + withoutTrailingDots(path, mask);
        }
        return maskWords(c, match);
      }
      if (g.tool !== undefined) return maskPath(c, match);
      if (g.home !== undefined) return maskAbsolute(c, match);
      if (g.abs !== undefined) {
        return withoutTrailingDots(match, (p) =>
          // A single-segment token like `/redact` is not a path.
          (c.win ? /^[\\/][^\\/]+[\\/]?$/ : /^\/[^/]+\/?$/).test(p) && !EXTENSION.test(p)
            ? maskWords(c, p)
            : maskAbsolute(c, p),
        );
      }
      if (g.rel !== undefined) {
        return withoutTrailingDots(match, (p) =>
          isRelativePath(c, p) ? maskRelative(c, p) : maskWords(c, p),
        );
      }
      if (g.file !== undefined) {
        return withoutTrailingDots(match, (p) =>
          NOT_FILES.has(p.toLowerCase()) ? maskWords(c, p) : maskRelative(c, p),
        );
      }
      return bars(match);
    });
  }
  return out;
}

// ---- public entry points -------------------------------------------------------------------

/** Mask one displayed string. Inactive policies return the input unchanged (same reference). */
export function redact(text: string, policy: Policy): string {
  const c = rulesFor(policy, text);
  if (!c) return text;
  return cached(`${policy.version}\u0000${text}`, () => applyRules(c, text));
}

const LINE = /^(\s*)((?:#{1,6}|[-*+>]|\d+[.)])(?:\s+|$))?(.*)$/;

function barLine(line: string): string {
  const m = LINE.exec(line);
  if (!m) return bars(line);
  return (m[1] ?? "") + (m[2] ?? "") + bars(m[3] ?? "");
}

function barCode(line: string): string {
  const indent = /^\s*/.exec(line)?.[0] ?? "";
  return indent + bars(line.slice(indent.length));
}

/** Under `work`: every line barred, keeping indentation and list, heading or quote markers. */
export function redactLines(text: string, policy: Policy): string {
  const c = rulesFor(policy, text);
  if (!c) return text;
  if (!c.work) return redact(text, policy);
  return cached(`L${policy.version}\u0000${text}`, () => text.split("\n").map(barLine).join("\n"));
}

function maskPathField(c: Compiled, field: string): string {
  const tab = field.indexOf("\t");
  const path = tab < 0 ? field : field.slice(0, tab);
  const rest = tab < 0 ? "" : field.slice(tab);
  const masked = path === "" || path === "/dev/null" ? path : maskPath(c, path);
  return masked + applyRules(c, rest);
}

const HUNK = /^(@@ [^@]* @@)(.*)$/;

/**
 * A unified diff. Under `work`: file headers through the path rule, hunk headers kept, content
 * lines keep their `+`/`-`/space/`\` prefix and bar the rest. Otherwise the whole patch is redacted.
 */
export function redactPatch(patch: string, policy: Policy): string {
  const c = rulesFor(policy, patch);
  if (!c) return patch;
  if (!c.work) return redact(patch, policy);
  return cached(`P${policy.version}\u0000${patch}`, () => {
    let header = true;
    return patch
      .split("\n")
      .map((line) => {
        if (line.startsWith("Index: ")) {
          header = true;
          return `Index: ${maskPathField(c, line.slice(7))}`;
        }
        if (/^=+$/.test(line)) {
          header = true;
          return line;
        }
        if (header && (line.startsWith("--- ") || line.startsWith("+++ "))) {
          return line.slice(0, 4) + maskPathField(c, line.slice(4));
        }
        const hunk = HUNK.exec(line);
        if (hunk) {
          header = false;
          return (hunk[1] ?? "") + bars(hunk[2] ?? "");
        }
        if (!header && /^[-+ \\]/.test(line)) return line.slice(0, 1) + bars(line.slice(1));
        if (line.startsWith("diff ")) header = true;
        return applyRules(c, line);
      })
      .join("\n");
  });
}

/**
 * A fence line, possibly inside a blockquote (`> ```ts`) or on a list item (`- ```ts`):
 * indent, `>` and list markers, then the marker and info. A backtick fence's info holds no backtick
 * (CommonMark), so ```` ```npm i``` ```` is inline code. Only an opening fence may carry a list marker.
 */
const FENCE = /^(\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+)?)(`{3,}|~{3,})(.*)$/;
const LIST_MARKER = /(?:[-*+]|\d+[.)])\s+$/;
const QUOTE_PREFIX = /^(?:\s*>)*\s*/;

/**
 * Markdown prose through `redact`; under `work`, fenced code blocks are barred per line with the
 * fence lines (and language label) kept. A fence inside a blockquote keeps each line's `>` markers
 * and ends with the quote. An unterminated fence (streaming) bars to the end.
 */
export function redactMarkdown(text: string, policy: Policy): string {
  const c = rulesFor(policy, text);
  if (!c) return text;
  if (!c.work) return redact(text, policy);
  return cached(`M${policy.version}\u0000${text}`, () => {
    const out: string[] = [];
    let prose: string[] = [];
    let fence: string | undefined;
    let quoted = false;
    const flush = () => {
      if (prose.length > 0) out.push(applyRules(c, prose.join("\n")));
      prose = [];
    };
    for (const line of text.split("\n")) {
      const m = FENCE.exec(line);
      const marker = m?.[2] ?? "";
      // A quoted fence closes when its blockquote does.
      if (fence !== undefined && quoted && !/^\s*>/.test(line)) fence = undefined;
      if (fence === undefined) {
        if (m && !(marker.startsWith("`") && (m[3] ?? "").includes("`"))) {
          flush();
          // The marker stays; the info string (label, title=…) takes the normal rules.
          out.push((m[1] ?? "") + marker + applyRules(c, m[3] ?? ""));
          fence = marker;
          quoted = (m[1] ?? "").includes(">");
        } else {
          prose.push(line);
        }
      } else if (
        m &&
        !LIST_MARKER.test(m[1] ?? "") &&
        marker[0] === fence[0] &&
        marker.length >= fence.length &&
        (m[3] ?? "").trim() === ""
      ) {
        out.push(line);
        fence = undefined;
      } else if (quoted) {
        const prefix = QUOTE_PREFIX.exec(line)?.[0] ?? "";
        out.push(prefix + bars(line.slice(prefix.length)));
      } else {
        out.push(barCode(line));
      }
    }
    flush();
    return out.join("\n");
  });
}

/** Under `work`: the first word (after `redact`) stays, every later non-space run is barred. */
export function redactCommand(text: string, policy: Policy): string {
  const c = rulesFor(policy, text);
  if (!c) return text;
  if (!c.work) return redact(text, policy);
  return cached(`C${policy.version}\u0000${text}`, () => {
    const masked = applyRules(c, text);
    const m = /^(\s*\S+)([\s\S]*)$/.exec(masked);
    if (!m) return masked;
    return (m[1] ?? "") + (m[2] ?? "").replace(/\S+/g, (run) => bars(run));
  });
}
