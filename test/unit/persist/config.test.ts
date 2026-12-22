import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_CONFIG,
  loadConfig,
  loadLayeredConfig,
  PROJECT_CONFIG,
  parseConfig,
  projectSettings,
} from "../../../src/persist/config.ts";
import { trustPath, trustProject } from "../../../src/persist/trust.ts";
import { DEFAULT_LOCAL_MODEL, DEFAULT_OBSERVER_MODEL } from "../../../src/runner/model-id.ts";

const OPEN_LOOPS_DEFAULT = DEFAULT_CONFIG.observer.openLoops;

describe("parseConfig: [images]", () => {
  test("protocol takes auto, kitty or blocks", () => {
    const { config, warnings } = parseConfig('[images]\nprotocol = "kitty"');
    expect(config.images.protocol).toBe("kitty");
    expect(warnings).toEqual([]);
  });

  test("another protocol warns and keeps auto", () => {
    const { config, warnings } = parseConfig('[images]\nprotocol = "sixel"');
    expect(config.images.protocol).toBe("auto");
    expect(warnings).toEqual([
      'config.toml line 2: images.protocol must be one of auto, kitty, blocks; using "auto"',
    ]);
  });
});

describe("parseConfig: [claude]", () => {
  test("model is read", () => {
    const { config, warnings } = parseConfig('[claude]\nmodel = "fable"');
    expect(config.claude.model).toBe("fable");
    expect(warnings).toEqual([]);
  });

  test("a model that is not a name warns and keeps opus", () => {
    for (const bad of ["5", '""']) {
      const { config, warnings } = parseConfig(`[claude]\nmodel = ${bad}`);
      expect(config.claude.model).toBe("opus");
      expect(warnings).toEqual([
        'config.toml line 2: claude.model must be a model name like opus; using "opus"',
      ]);
    }
  });

  test("path is read, and unset by default", () => {
    expect(DEFAULT_CONFIG.claude.path).toBeUndefined();
    const { config, warnings } = parseConfig('[claude]\npath = "/opt/claude/bin/claude"');
    expect(config.claude.path).toBe("/opt/claude/bin/claude");
    expect(warnings).toEqual([]);
  });

  test("a path that is not absolute warns and is not used", () => {
    for (const bad of ['"claude"', '""', "5"]) {
      const { config, warnings } = parseConfig(`[claude]\npath = ${bad}`);
      expect(config.claude.path).toBeUndefined();
      expect(warnings).toEqual([
        "config.toml line 2: claude.path must be an absolute path to the claude executable; using claude from PATH",
      ]);
    }
  });

  test("a project config cannot raise what housekeeping may spend", () => {
    const text = "[housekeeping]\ndaily_usd = 5\n";
    expect(parseConfig(text).config.housekeeping.dailyUsd).toBe(5);
    const layered = parseConfig(text, { file: PROJECT_CONFIG, base: DEFAULT_CONFIG });
    expect(layered.config.housekeeping.dailyUsd).toBe(0.1);
    expect(layered.warnings).toEqual([
      ".rig/config.toml line 2: housekeeping.daily_usd is read only from ~/.rig/config.toml; ignored",
    ]);
  });

  test("a project config cannot change how Rig updates", () => {
    const text = '[updates]\nmode = "off"\n';
    expect(parseConfig(text).config.updates.mode).toBe("off");
    const layered = parseConfig(text, { file: PROJECT_CONFIG, base: DEFAULT_CONFIG });
    expect(layered.config.updates.mode).toBe("auto");
    expect(layered.warnings).toEqual([
      ".rig/config.toml line 2: updates.mode is read only from ~/.rig/config.toml; ignored",
    ]);
    expect(parseConfig('[updates]\nmode = "always"').warnings).toEqual([
      'config.toml line 2: updates.mode must be one of auto, ask, off; using "auto"',
    ]);
  });

  test("a project config cannot set path", () => {
    const { config, warnings } = parseConfig('[claude]\npath = "/repo/claude"\n', {
      file: PROJECT_CONFIG,
      base: DEFAULT_CONFIG,
    });
    expect(config.claude.path).toBeUndefined();
    expect(warnings).toEqual([
      ".rig/config.toml line 2: claude.path is read only from ~/.rig/config.toml; ignored",
    ]);
  });
});

describe("parseConfig", () => {
  test("an empty file gives the defaults and no warnings", () => {
    expect(parseConfig("")).toEqual({ config: DEFAULT_CONFIG, warnings: [] });
  });

  test("defaults are the documented thresholds, auto theme, eval-picked observer, qwen3-coder local", () => {
    expect(DEFAULT_CONFIG).toEqual({
      health: {
        sameFileEdits: 4,
        failingCommand: 3,
        failingTest: 3,
        toolCalls: 40,
        turnMs: 15 * 60_000,
      },
      theme: { mode: "auto", color: "auto", motion: "on" },
      images: { protocol: "auto" },
      claude: { model: "opus" },
      observer: { model: DEFAULT_OBSERVER_MODEL, openLoops: OPEN_LOOPS_DEFAULT },
      recap: { idleMinutes: 15 },
      local: {
        models: [{ id: DEFAULT_LOCAL_MODEL }],
        firstOutputMs: 300_000,
        stallMs: 120_000,
        toolMs: 900_000,
      },
      housekeeping: { dailyUsd: 0.1 },
      updates: { mode: "auto" },
    });
  });

  test("reads every key", () => {
    const text = [
      "[health]",
      "same_file_edits = 6",
      "failing_command = 2",
      "failing_test = 5",
      "tool_calls = 80",
      "turn_minutes = 30",
      "",
      "[theme]",
      'mode = "light"',
      'color = "256"',
      'motion = "off"',
      "",
      "[images]",
      'protocol = "blocks"',
      "",
      "[observer]",
      'model = "acme/Tiny-GGUF:Q4_K_M"',
      "open_loops = true",
      "",
      "[claude]",
      'model = "sonnet"',
      "",
      "[recap]",
      "idle_minutes = 5",
      "",
      "[local]",
      'models = ["acme/Small-GGUF:Q4_K_M", { model = "acme/Big-GGUF:Q8_0", chat_template = "/t/big.jinja" }]',
      "first_output_seconds = 600",
      "stall_seconds = 30",
      "tool_seconds = 1200",
      "",
      "[housekeeping]",
      "daily_usd = 0.5",
      "",
      "[updates]",
      'mode = "ask"',
    ].join("\n");
    expect(parseConfig(text)).toEqual({
      config: {
        health: {
          sameFileEdits: 6,
          failingCommand: 2,
          failingTest: 5,
          toolCalls: 80,
          turnMs: 30 * 60_000,
        },
        theme: { mode: "light", color: "256", motion: "off" },
        images: { protocol: "blocks" },
        claude: { model: "sonnet" },
        observer: { model: "acme/Tiny-GGUF:Q4_K_M", openLoops: true },
        recap: { idleMinutes: 5 },
        local: {
          models: [
            { id: "acme/Small-GGUF:Q4_K_M" },
            { id: "acme/Big-GGUF:Q8_0", chatTemplate: "/t/big.jinja" },
          ],
          firstOutputMs: 600_000,
          stallMs: 30_000,
          toolMs: 1_200_000,
        },
        housekeeping: { dailyUsd: 0.5 },
        updates: { mode: "ask" },
      },
      warnings: [],
    });
  });

  test("a bad value resets only that key, and the warning names its line", () => {
    const text = "[health]\ntool_calls = 0\nfailing_test = 9\n";
    const { config, warnings } = parseConfig(text);
    expect(config.health.toolCalls).toBe(40);
    expect(config.health.failingTest).toBe(9);
    expect(warnings).toEqual([
      "config.toml line 2: health.tool_calls must be a whole number ≥ 1; using 40",
    ]);
  });

  test("wrong types and unknown choices fall back per key", () => {
    const text = [
      "[health]",
      'turn_minutes = "soon"',
      "same_file_edits = 2.5",
      "[theme]",
      'mode = "sepia"',
      "color = 256",
      'motion = "maybe"',
      "[observer]",
      'model = ""',
      'open_loops = "yes"',
    ].join("\n");
    const { config, warnings } = parseConfig(text);
    expect(config).toEqual(DEFAULT_CONFIG);
    expect(warnings).toEqual([
      "config.toml line 2: health.turn_minutes must be a number > 0; using 15",
      "config.toml line 3: health.same_file_edits must be a whole number ≥ 1; using 4",
      'config.toml line 5: theme.mode must be one of auto, dark, light; using "auto"',
      'config.toml line 6: theme.color must be one of auto, 256, truecolor; using "auto"',
      'config.toml line 7: theme.motion must be one of on, off; using "on"',
      `config.toml line 9: observer.model must be a model id like owner/repo:quant; using "${DEFAULT_OBSERVER_MODEL}"`,
      `config.toml line 10: observer.open_loops must be true or false; using ${OPEN_LOOPS_DEFAULT}`,
    ]);
  });

  test("a pre-runner observer model id warns with its line and uses the default", () => {
    const { config, warnings } = parseConfig('[observer]\nmodel = "qwen3-coder:latest"\n');
    expect(config.observer.model).toBe(DEFAULT_OBSERVER_MODEL);
    expect(warnings).toEqual([
      `config.toml line 2: observer.model must be a model id like owner/repo:quant; using "${DEFAULT_OBSERVER_MODEL}"`,
    ]);
  });

  test("local.models: a bad entry warns with its line and is dropped, the rest stay", () => {
    const text =
      '[local]\nmodels = ["qwen3-coder:latest", "acme/Ok-GGUF:Q4_K_M", { model = "acme/Ok-GGUF:Q4_K_M", chat_template = 3 }]\n';
    const { config, warnings } = parseConfig(text);
    expect(config.local.models).toEqual([{ id: "acme/Ok-GGUF:Q4_K_M" }]);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toStartWith("config.toml line 2: local.models entry 1 must be");
    expect(warnings[1]).toStartWith("config.toml line 2: local.models entry 3 must be");
  });

  test("local.models with nothing usable falls back to the default", () => {
    const { config, warnings } = parseConfig('[local]\nmodels = ["qwen3-coder:latest"]\n');
    expect(config.local.models).toEqual([{ id: DEFAULT_LOCAL_MODEL }]);
    expect(warnings.at(-1)).toBe(
      "config.toml line 2: local.models has no usable entry; using the default",
    );
    expect(parseConfig("[local]\nmodels = []\n").config.local.models).toEqual([
      { id: DEFAULT_LOCAL_MODEL },
    ]);
    expect(parseConfig('[local]\nmodels = "x"\n').warnings).toEqual([
      "config.toml line 2: local.models must be a list of models; using the default",
    ]);
  });

  test("a leftover local.model warns that local.models replaced it", () => {
    const { config, warnings } = parseConfig('[local]\nmodel = "qwen3-coder:latest"\n');
    expect(config.local.models).toEqual([{ id: DEFAULT_LOCAL_MODEL }]);
    expect(warnings).toEqual([
      "config.toml line 2: local.model was replaced by local.models; ignored",
    ]);
  });

  test("a bad recap idle falls back to 15 minutes", () => {
    const { config, warnings } = parseConfig("[recap]\nidle_minutes = 0\n");
    expect(config.recap.idleMinutes).toBe(15);
    expect(warnings).toEqual([
      "config.toml line 2: recap.idle_minutes must be a number > 0; using 15",
    ]);
  });

  test("a bad hang limit falls back to its default, naming it in seconds", () => {
    const { config, warnings } = parseConfig("[local]\nstall_seconds = 0\n");
    expect(config.local.stallMs).toBe(120_000);
    expect(warnings).toEqual([
      "config.toml line 2: local.stall_seconds must be a number > 0; using 120",
    ]);
  });

  test("unknown keys and tables are warned about and ignored", () => {
    const text = 'top = 1\n[health]\ntool_cals = 50\n[colours]\nfg = "red"\n';
    const { config, warnings } = parseConfig(text);
    expect(config).toEqual(DEFAULT_CONFIG);
    expect(warnings).toEqual([
      "config.toml line 1: unknown key top; ignored",
      "config.toml line 3: unknown key health.tool_cals; ignored",
      "config.toml line 4: unknown key colours; ignored",
    ]);
  });

  test("a section that is not a table is reset", () => {
    const { config, warnings } = parseConfig("health = 3\n");
    expect(config).toEqual(DEFAULT_CONFIG);
    expect(warnings).toEqual(["config.toml line 1: health must be a table; using defaults"]);
  });

  test("dotted keys find their line too", () => {
    const { warnings } = parseConfig("health.tool_calls = -1\n");
    expect(warnings).toEqual([
      "config.toml line 1: health.tool_calls must be a whole number ≥ 1; using 40",
    ]);
  });

  test("a TOML syntax error means all defaults, naming the line", () => {
    const text = "[health]\ntool_calls = 50\n\nfailing_test = = 2\n";
    const { config, warnings } = parseConfig(text);
    expect(config).toEqual(DEFAULT_CONFIG);
    expect(warnings).toEqual([
      "config.toml line 4: Expected a value but found '='; using defaults",
    ]);
  });

  test("a valid multi-line array does not hide the real error line", () => {
    const text = "a = [\n  1,\n  2,\n]\n[x]\n[x]\n";
    expect(parseConfig(text).warnings).toEqual([
      "config.toml line 6: Cannot redefine table 'x'; using defaults",
    ]);
  });
});

describe("loadConfig", () => {
  const dir = mkdtempSync(join(tmpdir(), "rig-config-"));

  test("a missing file gives the defaults silently", () => {
    expect(loadConfig(join(dir, "none.toml"))).toEqual({ config: DEFAULT_CONFIG, warnings: [] });
  });

  test("reads the file from disk", () => {
    const path = join(dir, "config.toml");
    writeFileSync(path, "[health]\ntool_calls = 12\n");
    expect(loadConfig(path).config.health.toolCalls).toBe(12);
  });

  test("an unreadable path warns and gives the defaults", () => {
    const { config, warnings } = loadConfig(dir);
    expect(config).toEqual(DEFAULT_CONFIG);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toStartWith("config.toml: couldn't read it");
  });
});

describe("project config layering", () => {
  const GLOBAL =
    '[claude]\nmodel = "fable"\n[health]\ntool_calls = 30\n[local]\nmodels = ["acme/One-GGUF:Q4_K_M", "acme/Two-GGUF:Q4_K_M"]\n';
  const layer = (text: string) =>
    parseConfig(text, { file: PROJECT_CONFIG, base: parseConfig(GLOBAL).config });

  test("a project key replaces the global one; keys it doesn't set keep the global value", () => {
    const { config, warnings } = layer('[claude]\nmodel = "sonnet"\n');
    expect(warnings).toEqual([]);
    expect(config.claude.model).toBe("sonnet");
    expect(config.health.toolCalls).toBe(30);
    expect(config.local.models.map((m) => m.id)).toEqual([
      "acme/One-GGUF:Q4_K_M",
      "acme/Two-GGUF:Q4_K_M",
    ]);
    expect(config.health.sameFileEdits).toBe(DEFAULT_CONFIG.health.sameFileEdits);
  });

  test("a project local.models replaces the whole global list", () => {
    const { config } = layer('[local]\nmodels = ["acme/Three-GGUF:Q8_0"]\n');
    expect(config.local.models).toEqual([{ id: "acme/Three-GGUF:Q8_0" }]);
  });

  test("the base is never changed by layering", () => {
    const base = parseConfig(GLOBAL).config;
    parseConfig('[claude]\nmodel = "sonnet"\n', { file: PROJECT_CONFIG, base });
    expect(base.claude.model).toBe("fable");
  });

  test("warnings name the project file; a bad project key keeps the global value", () => {
    const { config, warnings } = layer('[claude]\nmodel = "sonnet"\n[health]\ntool_calls = 0\n');
    expect(config.health.toolCalls).toBe(30);
    expect(config.claude.model).toBe("sonnet");
    expect(warnings).toEqual([
      ".rig/config.toml line 4: health.tool_calls must be a whole number ≥ 1; ignored",
    ]);
    expect(layer('[local]\nmodels = "x"\n').warnings).toEqual([
      ".rig/config.toml line 2: local.models must be a list of models; ignored",
    ]);
    expect(layer("[nope]\nx = 1\n").warnings).toEqual([
      ".rig/config.toml line 1: unknown key nope; ignored",
    ]);
  });

  test("a project syntax error drops the whole project file and the global config stands", () => {
    const { config, warnings } = layer('[claude]\nmodel = "sonnet"\n[health\n');
    expect(config).toEqual(parseConfig(GLOBAL).config);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toStartWith(".rig/config.toml line 3: ");
    expect(warnings[0]).toEndWith("; ignored");
  });
});

describe("loadLayeredConfig: trust", () => {
  const PROJECT = '[claude]\nmodel = "sonnet"\n[health]\ntool_calls = 0\n';
  function setup(project: string | null = PROJECT) {
    const home = mkdtempSync(join(tmpdir(), "rig-layer-home-"));
    const root = mkdtempSync(join(tmpdir(), "rig-layer-root-"));
    writeFileSync(join(home, "config.toml"), '[claude]\nmodel = "fable"\n');
    if (project !== null) {
      mkdirSync(join(root, ".rig"));
      writeFileSync(join(root, ".rig", "config.toml"), project);
    }
    return { home, root, path: join(root, ".rig", "config.toml") };
  }

  test("no project config: the global config alone, no project", () => {
    const { home, root } = setup(null);
    const loaded = loadLayeredConfig(home, root);
    expect(loaded.config.claude.model).toBe("fable");
    expect(loaded.warnings).toEqual([]);
    expect(loaded.project).toBeUndefined();
  });

  test("no trust file: the project config is read but ignored", () => {
    const { home, root, path } = setup();
    const loaded = loadLayeredConfig(home, root);
    expect(loaded.config.claude.model).toBe("fable");
    expect(loaded.warnings).toEqual([]);
    expect(loaded.project).toEqual({ path, text: PROJECT, trusted: false });
  });

  test("a trusted hash: the project config applies over the global, its warnings name it", () => {
    const { home, root, path } = setup();
    trustProject(home, root, PROJECT);
    const loaded = loadLayeredConfig(home, root);
    expect(loaded.config.claude.model).toBe("sonnet");
    expect(loaded.warnings).toEqual([
      ".rig/config.toml line 4: health.tool_calls must be a whole number ≥ 1; ignored",
    ]);
    expect(loaded.project).toEqual({ path, text: PROJECT, trusted: true });
  });

  test("text edited after trust: ignored again", () => {
    const { home, root, path } = setup();
    trustProject(home, root, PROJECT);
    const edited = PROJECT.replace("sonnet", "haiku");
    writeFileSync(path, edited);
    const loaded = loadLayeredConfig(home, root);
    expect(loaded.config.claude.model).toBe("fable");
    expect(loaded.project).toEqual({ path, text: edited, trusted: false });
  });

  test("a corrupt trust.json: ignored, no throw", () => {
    const { home, root } = setup();
    writeFileSync(trustPath(home), '{"v": 1, "projects": ');
    const loaded = loadLayeredConfig(home, root);
    expect(loaded.config.claude.model).toBe("fable");
    expect(loaded.project?.trusted).toBe(false);
  });

  test("trust for another root never applies here", () => {
    const { home, root } = setup();
    trustProject(home, `${root}-other`, PROJECT);
    expect(loadLayeredConfig(home, root).project?.trusted).toBe(false);
  });

  test("started in ~: the project folder is Rig's home, so its config.toml is only the global", () => {
    const root = mkdtempSync(join(tmpdir(), "rig-layer-root-"));
    const home = join(root, ".rig");
    mkdirSync(home);
    writeFileSync(join(home, "config.toml"), '[claude]\nmodel = "fable"\n');
    const loaded = loadLayeredConfig(home, root);
    expect(loaded.project).toBeUndefined();
    expect(loaded.config.claude.model).toBe("fable");
    expect(loaded.warnings).toEqual([]);
  });

  test("an unreadable project config warns, names the file, and is not offered", () => {
    const { home, root } = setup(null);
    mkdirSync(join(root, ".rig", "config.toml"), { recursive: true });
    const loaded = loadLayeredConfig(home, root);
    expect(loaded.project).toBeUndefined();
    expect(loaded.config.claude.model).toBe("fable");
    expect(loaded.warnings).toHaveLength(1);
    expect(loaded.warnings[0]).toStartWith(".rig/config.toml: couldn't read it");
  });
});

describe("projectSettings: what a project config would set", () => {
  test("every setting the file would apply, one path = value each, comments and padding dropped", () => {
    const text = [
      "# looks harmless",
      "",
      "[claude]",
      'model = " sonnet "',
      ...Array.from({ length: 30 }, () => "# padding"),
      "[local]",
      'models = ["acme/Three-GGUF:Q8_0", { model = "acme/Four-GGUF:Q4_K_M", chat_template = "/t.jinja" }]',
      "stall_seconds = 90",
      "[observer]",
      "open_loops = true",
      "",
    ].join("\n");
    expect(projectSettings(text)).toEqual({
      settings: [
        'claude.model = "sonnet"',
        'local.models = ["acme/Three-GGUF:Q8_0", { model = "acme/Four-GGUF:Q4_K_M", chat_template = "/t.jinja" }]',
        "local.stall_seconds = 90",
        "observer.open_loops = true",
      ],
      warnings: [],
    });
  });

  test("a bad key is not a setting; its warning names the project file", () => {
    expect(projectSettings('[health]\ntool_calls = 0\n[theme]\nmode = "dark"\n')).toEqual({
      settings: ['theme.mode = "dark"'],
      warnings: [".rig/config.toml line 2: health.tool_calls must be a whole number ≥ 1; ignored"],
    });
  });

  test("a syntax error sets nothing", () => {
    const { settings, warnings } = projectSettings('[claude]\nmodel = "sonnet"\n[health\n');
    expect(settings).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toStartWith(".rig/config.toml line 3: ");
  });

  test("an empty or comment-only file sets nothing", () => {
    expect(projectSettings("# nothing\n")).toEqual({ settings: [], warnings: [] });
  });
});

describe("inherited object names are unknown keys, never fields", () => {
  const NAMES = ["constructor", "toString", "__proto__", "hasOwnProperty"];
  const texts = NAMES.flatMap((name) => [
    `[health]\n${name} = 1\n`,
    `[${name}]\nx = 1\n`,
    `${name} = 1\n`,
    `[local]\n${name} = "x"\n`,
  ]);

  test("global layer: no throw, defaults kept, nothing set", () => {
    for (const text of texts) {
      const { config } = parseConfig(text);
      expect(config).toEqual(DEFAULT_CONFIG);
    }
    expect(parseConfig("[health]\nconstructor = 1\n").warnings).toEqual([
      "config.toml line 2: unknown key health.constructor; ignored",
    ]);
    expect(parseConfig("[toString]\nx = 1\n").warnings).toEqual([
      "config.toml line 1: unknown key toString; ignored",
    ]);
  });

  test("project layer: no throw, the base kept", () => {
    const base = parseConfig('[claude]\nmodel = "fable"\n').config;
    for (const text of texts) {
      expect(parseConfig(text, { file: PROJECT_CONFIG, base }).config).toEqual(base);
    }
    expect(
      parseConfig("[health]\ntoString = 1\n", { file: PROJECT_CONFIG, base }).warnings,
    ).toEqual([".rig/config.toml line 2: unknown key health.toString; ignored"]);
  });

  test("projectSettings: no throw, nothing set", () => {
    for (const text of texts) expect(projectSettings(text).settings).toEqual([]);
  });
});
