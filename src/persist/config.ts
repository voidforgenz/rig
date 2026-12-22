/**
 * `~/.rig/config.toml`, parsed with Bun's built-in TOML parser and checked per key with
 * zod. A bad value resets only that key; a TOML syntax error resets the whole file. Every problem
 * becomes a warning naming its file and line. The file is read once at start.
 *
 * A project's own `.rig/config.toml` layers over it key by key, but only when trusted:
 * defaults < global < project.
 */
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { DEFAULT_THRESHOLDS, type HealthThresholds } from "../detectors/health.ts";
import type { NoProgressLimits } from "../detectors/no-progress.ts";
import { DEFAULT_LOCAL_MODEL, DEFAULT_OBSERVER_MODEL, parseModelId } from "../runner/model-id.ts";
import type { LocalModel } from "../runner/runner.ts";
import type { UpdateMode } from "../update/mode.ts";
import { isRigHome, projectDir } from "./project-dir.ts";
import { isTrusted } from "./trust.ts";

export type ColorDepth = "truecolor" | "256";
export type ThemeMode = "light" | "dark";

export interface RigConfig {
  health: HealthThresholds;
  theme: { mode: "auto" | ThemeMode; color: "auto" | ColorDepth; motion: "on" | "off" };
  /** How images are drawn; OpenTUI's auto uses blocks inside tmux. */
  images: { protocol: "auto" | "kitty" | "blocks" };
  /**
   * `model`: the model new Claude tabs start on, a value of the adapter's `model` option (`opus`,
   * `fable`, ...). `path`: the claude executable, when it is not on PATH (`platform/claude-bin.ts`);
   * read from the global config only.
   */
  claude: { model: string; path?: string };
  observer: { model: string; openLoops: boolean };
  /** The recap block: how long away counts as returning. */
  recap: { idleMinutes: number };
  /** The local profile: the models `/local` offers (the first is preselected) and no-progress limits. */
  local: { models: LocalModel[] } & NoProgressLimits;
  /** The most `/housekeeping` may spend in a day; read from the global config only. */
  housekeeping: { dailyUsd: number };
  /**
   * `auto` downloads a newer Rig and installs it at the next start, `ask` only tells, `off` never
   * looks. Read from the global config only.
   */
  updates: { mode: UpdateMode };
}

export interface LoadedConfig {
  config: RigConfig;
  warnings: string[];
}

const MINUTE_MS = 60_000;

export const DEFAULT_CONFIG: RigConfig = {
  health: DEFAULT_THRESHOLDS,
  theme: { mode: "auto", color: "auto", motion: "on" },
  images: { protocol: "auto" },
  claude: { model: "opus" },
  observer: { model: DEFAULT_OBSERVER_MODEL, openLoops: false },
  recap: { idleMinutes: 15 },
  local: {
    models: [{ id: DEFAULT_LOCAL_MODEL }],
    // A first output took 126 s on a smaller model than the default.
    firstOutputMs: 5 * MINUTE_MS,
    stallMs: 2 * MINUTE_MS,
    toolMs: 15 * MINUTE_MS,
  },
  housekeeping: { dailyUsd: 0.1 },
  updates: { mode: "auto" },
};

const FILE = "config.toml";
/** The project config, as warnings and the trust window name it. */
export const PROJECT_CONFIG = ".rig/config.toml";

/** A project's `.rig/config.toml` as boot read it, once. */
export interface ProjectConfig {
  path: string;
  text: string;
  trusted: boolean;
}

export interface LayeredConfig extends LoadedConfig {
  /** Present when the project has a readable `.rig/config.toml`, trusted or not. */
  project?: ProjectConfig;
}

/** Parsing a project config over the global one: warnings name `file`, bad keys keep `base`. */
export interface Layer {
  file: string;
  base: RigConfig;
}
/** Prefix parsing is quadratic; past this the syntax error is reported without a line. */
const MAX_LINE_SEARCH = 2000;

interface Field {
  schema: z.ZodType;
  rule: string;
  /** The default, as the warning shows it. */
  shown: string;
  set(config: RigConfig, value: unknown): void;
}

const count = z.number().int().min(1);
const COUNT_RULE = "a whole number ≥ 1";

const health = (key: keyof HealthThresholds): Field => ({
  schema: count,
  rule: COUNT_RULE,
  shown: String(DEFAULT_THRESHOLDS[key]),
  set: (c, v) => {
    c.health[key] = v as number;
  },
});

const choice = <T extends string>(
  choices: readonly T[],
  set: Field["set"],
  fallback = "auto",
): Field => ({
  schema: z.enum(choices as [T, ...T[]]),
  rule: `one of ${choices.join(", ")}`,
  shown: `"${fallback}"`,
  set,
});

const seconds = (key: keyof NoProgressLimits): Field => ({
  schema: z.number().positive(),
  rule: "a number > 0",
  shown: String(DEFAULT_CONFIG.local[key] / 1000),
  set: (c, v) => {
    c.local[key] = (v as number) * 1000;
  },
});

const MODELS_RULE =
  'a model id like owner/repo:quant, or { model = "owner/repo:quant", chat_template = "<path>" }';

/**
 * `local.models`: each entry is checked on its own. A bad one warns and is dropped; with none
 * left the default stays.
 */
function readLocalModels(
  raw: unknown,
  where: string,
  warnings: string[],
  fallback: string,
): LocalModel[] | undefined {
  if (!Array.isArray(raw)) {
    warnings.push(`${where}: local.models must be a list of models; ${fallback}`);
    return undefined;
  }
  const models: LocalModel[] = [];
  for (const [i, entry] of raw.entries()) {
    const table = entry !== null && typeof entry === "object" && !Array.isArray(entry);
    const id = table ? (entry as { model?: unknown }).model : entry;
    const template = table ? (entry as { chat_template?: unknown }).chat_template : undefined;
    const extra = table
      ? Object.keys(entry).filter((k) => k !== "model" && k !== "chat_template")
      : [];
    if (
      typeof id !== "string" ||
      !parseModelId(id).ok ||
      (template !== undefined && (typeof template !== "string" || template === "")) ||
      extra.length > 0
    ) {
      warnings.push(`${where}: local.models entry ${i + 1} must be ${MODELS_RULE}; ignored`);
    } else if (models.some((m) => m.id === id)) {
      warnings.push(`${where}: local.models lists ${id} twice; the repeat is ignored`);
    } else {
      models.push(template === undefined ? { id } : { id, chatTemplate: template as string });
    }
  }
  if (models.length === 0) {
    if (raw.length > 0) warnings.push(`${where}: local.models has no usable entry; ${fallback}`);
    return undefined;
  }
  return models;
}

const GLOBAL_ONLY = new Set(["claude.path", "housekeeping.daily_usd", "updates.mode"]);

const FIELDS: Record<string, Record<string, Field>> = {
  health: {
    same_file_edits: health("sameFileEdits"),
    failing_command: health("failingCommand"),
    failing_test: health("failingTest"),
    tool_calls: health("toolCalls"),
    turn_minutes: {
      schema: z.number().positive(),
      rule: "a number > 0",
      shown: String(DEFAULT_THRESHOLDS.turnMs / MINUTE_MS),
      set: (c, v) => {
        c.health.turnMs = (v as number) * MINUTE_MS;
      },
    },
  },
  theme: {
    mode: choice(["auto", "dark", "light"], (c, v) => {
      c.theme.mode = v as RigConfig["theme"]["mode"];
    }),
    color: choice(["auto", "256", "truecolor"], (c, v) => {
      c.theme.color = v as RigConfig["theme"]["color"];
    }),
    motion: choice(
      ["on", "off"],
      (c, v) => {
        c.theme.motion = v as RigConfig["theme"]["motion"];
      },
      "on",
    ),
  },
  images: {
    protocol: choice(["auto", "kitty", "blocks"], (c, v) => {
      c.images.protocol = v as RigConfig["images"]["protocol"];
    }),
  },
  claude: {
    model: {
      schema: z.string().trim().min(1),
      rule: "a model name like opus",
      shown: '"opus"',
      set: (c, v) => {
        c.claude.model = v as string;
      },
    },
    path: {
      schema: z.string().refine((v) => isAbsolute(v)),
      rule: "an absolute path to the claude executable",
      shown: "claude from PATH",
      set: (c, v) => {
        c.claude.path = v as string;
      },
    },
  },
  observer: {
    model: {
      schema: z.string().refine((v) => parseModelId(v).ok),
      rule: "a model id like owner/repo:quant",
      shown: `"${DEFAULT_OBSERVER_MODEL}"`,
      set: (c, v) => {
        c.observer.model = v as string;
      },
    },
    open_loops: {
      schema: z.boolean(),
      rule: "true or false",
      shown: "false",
      set: (c, v) => {
        c.observer.openLoops = v as boolean;
      },
    },
  },
  recap: {
    idle_minutes: {
      schema: z.number().positive(),
      rule: "a number > 0",
      shown: String(DEFAULT_CONFIG.recap.idleMinutes),
      set: (c, v) => {
        c.recap.idleMinutes = v as number;
      },
    },
  },
  local: {
    first_output_seconds: seconds("firstOutputMs"),
    stall_seconds: seconds("stallMs"),
    tool_seconds: seconds("toolMs"),
  },
  housekeeping: {
    daily_usd: {
      schema: z.number().positive().max(10),
      rule: "a number > 0, at most 10",
      shown: String(DEFAULT_CONFIG.housekeeping.dailyUsd),
      set: (c, v) => {
        c.housekeeping.dailyUsd = v as number;
      },
    },
  },
  updates: {
    mode: choice(["auto", "ask", "off"], (c, v) => {
      c.updates.mode = v as UpdateMode;
    }),
  },
};

/**
 * Parses `text` onto the defaults, or with `layer` onto a copy of `layer.base`: then a bad key or a
 * syntax error leaves the base's value, and every warning ends in "ignored". Each setting that
 * applies is pushed to `applied` as `path = value`.
 */
export function parseConfig(text: string, layer?: Layer, applied?: string[]): LoadedConfig {
  const file = layer?.file ?? FILE;
  const config = structuredClone(layer?.base ?? DEFAULT_CONFIG);
  let parsed: Record<string, unknown>;
  try {
    parsed = Bun.TOML.parse(text) as Record<string, unknown>;
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).replace(
      /^TOML Parse error: /,
      "",
    );
    const fallback = layer ? "ignored" : "using defaults";
    return {
      config,
      warnings: [`${at(file, syntaxErrorLine(text))}: ${message}; ${fallback}`],
    };
  }

  const lines = keyLines(text);
  const where = (path: string) => at(file, lines.get(path));
  const warnings: string[] = [];
  for (const [section, value] of Object.entries(parsed)) {
    // Own names only: `constructor` or `toString` in a file must read as unknown, never as a field.
    const fields = Object.hasOwn(FIELDS, section) ? FIELDS[section] : undefined;
    if (!fields) {
      warnings.push(`${where(section)}: unknown key ${section}; ignored`);
      continue;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      warnings.push(
        `${where(section)}: ${section} must be a table; ${layer ? "ignored" : "using defaults"}`,
      );
      continue;
    }
    for (const [key, raw] of Object.entries(value)) {
      const path = `${section}.${key}`;
      if (path === "local.models") {
        const models = readLocalModels(
          raw,
          where(path),
          warnings,
          layer ? "ignored" : "using the default",
        );
        if (models) {
          config.local.models = models;
          const shown = models.map((m) =>
            m.chatTemplate === undefined ? m.id : { model: m.id, chat_template: m.chatTemplate },
          );
          applied?.push(`${path} = ${tomlValue(shown)}`);
        }
        continue;
      }
      // The executable Rig runs, what it may spend and how it updates must not come from a repository's config.
      if (GLOBAL_ONLY.has(path) && layer) {
        warnings.push(`${where(path)}: ${path} is read only from ~/.rig/config.toml; ignored`);
        continue;
      }
      if (path === "local.model") {
        warnings.push(`${where(path)}: local.model was replaced by local.models; ignored`);
        continue;
      }
      const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
      if (!field) {
        warnings.push(`${where(path)}: unknown key ${path}; ignored`);
        continue;
      }
      const checked = field.schema.safeParse(raw);
      if (checked.success) {
        field.set(config, checked.data);
        applied?.push(`${path} = ${tomlValue(checked.data)}`);
      } else {
        const fallback = layer ? "ignored" : `using ${field.shown}`;
        warnings.push(`${where(path)}: ${path} must be ${field.rule}; ${fallback}`);
      }
    }
  }
  return { config, warnings };
}

/** A missing file means defaults, silently; an unreadable one warns. */
export function loadConfig(path: string): LoadedConfig {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { config: structuredClone(DEFAULT_CONFIG), warnings: [] };
    }
    const reason = error instanceof Error ? error.message : String(error);
    return {
      config: structuredClone(DEFAULT_CONFIG),
      warnings: [`${FILE}: couldn't read it (${reason}); using defaults`],
    };
  }
  return parseConfig(text);
}

/**
 * Everything a project config's text would set, as `path = value` rows, and its warnings: what the
 * trust window lists, so no setting hides below comments or padding.
 */
export function projectSettings(text: string): { settings: string[]; warnings: string[] } {
  const settings: string[] = [];
  const { warnings } = parseConfig(text, { file: PROJECT_CONFIG, base: DEFAULT_CONFIG }, settings);
  return { settings, warnings };
}

/** A checked value written back as TOML: strings quoted, lists and inline tables spelled out. */
function tomlValue(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(tomlValue).join(", ")}]`;
  if (value !== null && typeof value === "object") {
    const pairs = Object.entries(value).map(([k, v]) => `${k} = ${tomlValue(v)}`);
    return `{ ${pairs.join(", ")} }`;
  }
  return String(value);
}

/**
 * The global config, then the project's `.rig/config.toml` over it when trust.json holds the hash
 * of exactly the text read here. The project file is read once; `project.text` is that read, the
 * text the trust window shows and the only text a trust may be written for. An unreadable project
 * file warns and is treated as absent.
 */
export function loadLayeredConfig(home: string, root: string): LayeredConfig {
  const global = loadConfig(join(home, FILE));
  if (isRigHome(root, home)) return global;
  const path = join(projectDir(root), FILE);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return global;
    const reason = error instanceof Error ? error.message : String(error);
    return {
      ...global,
      warnings: [...global.warnings, `${PROJECT_CONFIG}: couldn't read it (${reason}); ignored`],
    };
  }
  if (!isTrusted(home, root, text)) {
    return { ...global, project: { path, text, trusted: false } };
  }
  const layered = parseConfig(text, { file: PROJECT_CONFIG, base: global.config });
  return {
    config: layered.config,
    warnings: [...global.warnings, ...layered.warnings],
    project: { path, text, trusted: true },
  };
}

function at(file: string, line: number | undefined): string {
  return line === undefined ? file : `${file} line ${line}`;
}

/**
 * Bun's TOML errors carry no usable position, so the line is the one after the longest prefix of
 * the file that still parses.
 */
function syntaxErrorLine(text: string): number | undefined {
  const lines = text.split("\n");
  if (lines.length > MAX_LINE_SEARCH) return undefined;
  let good = 0;
  for (let n = 1; n <= lines.length; n++) {
    try {
      Bun.TOML.parse(lines.slice(0, n).join("\n"));
      good = n;
    } catch {
      // keep looking: a multi-line value parses again once it closes
    }
  }
  return Math.min(good + 1, lines.length);
}

/** `section` and `section.key` -> the 1-based line that first defines it. */
function keyLines(text: string): Map<string, number> {
  const found = new Map<string, number>();
  const add = (path: string, line: number) => {
    if (!found.has(path)) found.set(path, line);
  };
  let table: string | undefined;
  for (const [i, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    const header = /^\[\[?\s*([^\][]+?)\s*\]\]?\s*(#.*)?$/.exec(line);
    if (header) {
      table = header[1] as string;
      add(table, i + 1);
      continue;
    }
    const key = /^([A-Za-z0-9_.-]+)\s*=/.exec(line);
    if (!key) continue;
    const path = table ? `${table}.${key[1]}` : (key[1] as string);
    const parts = path.split(".");
    for (let n = 1; n <= parts.length; n++) add(parts.slice(0, n).join("."), i + 1);
  }
  return found;
}
