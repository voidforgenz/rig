#!/usr/bin/env bun
// RIG_ADAPTER=1: this process is a session's claude-agent-acp child (platform/self.ts), so it only
// serves ACP: no preload, supervisor or TUI, and nothing else on stdout.
if (process.env.RIG_ADAPTER === "1") {
  const { serveAdapter } = await import("./acp/adapter-mode.ts");
  await serveAdapter();
} else {
  await runRig();
}

async function runRig(): Promise<void> {
  const { COMPILED, sourceDir, userArgs } = await import("./platform/self.ts");

  // Answered before anything else is loaded or looked for, Claude Code included.
  if (["--version", "-v"].includes(userArgs()[0] ?? "")) {
    const { BUILT_COMMIT, versionLine } = await import("./platform/build-info.ts");
    const { VERSION } = await import("./platform/version.ts");
    process.stdout.write(`${versionLine(VERSION, BUILT_COMMIT)}\n`);
    return;
  }

  // Bun reads bunfig.toml (and its Solid preload) only from the working directory, and Rig runs from
  // the project being worked on. Load the preload here, then the JSX modules. A binary was built
  // with the transform already applied (scripts/build.ts). The build's constant is read here rather
  // than through platform/self.ts so the bundler sees `typeof true` and drops the preload's Babel.
  if (typeof RIG_COMPILED === "undefined") await import("./app/preload.ts");

  const { join } = await import("node:path");
  const { launchAdapter } = await import("./acp/client.ts");
  const { boot, rigHome } = await import("./app/boot.tsx");
  const { initLocal, localConfigDir } = await import("./persist/init-local.ts");
  const { claudeEnv, localEnv, sideEnv } = await import("./session/profile.ts");

  const home = rigHome(process.env);

  if (userArgs()[0] === "init-local") {
    const { ok, message } = initLocal(home);
    (ok ? process.stdout : process.stderr).write(`${message}\n`);
    process.exit(ok ? 0 : 1);
  }

  // Before any TUI: the adapter needs a recent Claude Code. The path found reaches the child, and
  // so every adapter launch below, as CLAUDE_CODE_EXECUTABLE.
  const { findClaude, needsClaudeLookup, systemRun, systemWhich } = await import(
    "./platform/claude-bin.ts"
  );
  if (needsClaudeLookup(process.env)) {
    const { loadConfig } = await import("./persist/config.ts");
    const configFile = join(home, "config.toml");
    const claude = findClaude({
      env: process.env,
      home: (await import("node:os")).homedir(),
      configured: loadConfig(configFile).config.claude.path,
      configFile,
      which: (cmd) => systemWhich(cmd, process.env),
      run: systemRun,
    });
    if (!claude.ok) {
      process.stderr.write(`${claude.message}\n`);
      process.exit(1);
    }
    process.env.CLAUDE_CODE_EXECUTABLE = claude.path;
  }

  // The first process only supervises; the Rig you see is its child, so /reload can restart it.
  if (process.env.RIG_SUPERVISED !== "1") {
    const { superviseMain } = await import("./app/supervisor.ts");
    process.exit(await superviseMain(userArgs(), COMPILED ? await installer(home) : undefined));
  }

  const cwd = process.cwd();
  await boot({
    ...(COMPILED ? await updates(home) : {}),
    launch: launchAdapter({ cwd, env: claudeEnv(process.env) }),
    // Read at launch, after boot's preflight has waited for the runner. The key goes to the child's
    // environment only.
    launchLocal: (model, runner) => {
      const state = runner.state();
      if (state.phase !== "ready") throw new Error("The local model server is not ready.");
      return launchAdapter({
        cwd,
        env: localEnv(process.env, {
          configDir: localConfigDir(home),
          baseUrl: state.baseUrl,
          key: state.key,
          model: runner.alias(model),
        }),
      });
    },
    launchUsage: (dir) => launchAdapter({ cwd: dir, env: sideEnv(process.env) }),
    cwd,
    env: process.env,
    restoreRunId: process.env.RIG_RESTORE_RUN,
    reloadFile: process.env.RIG_RELOAD_FILE,
    sourceDir: sourceDir(),
  });
}

/** Replaces this app with a downloaded update between one run of Rig and the next. */
async function installer(home: string) {
  const { join } = await import("node:path");
  const { loadConfig } = await import("./persist/config.ts");
  const { VERSION } = await import("./platform/version.ts");
  const { createInstaller } = await import("./update/installer.ts");
  return createInstaller({
    home,
    current: VERSION,
    mode: () => loadConfig(join(home, "config.toml")).config.updates.mode,
  });
}

/** The running app's half: it looks for updates, and says when a new version has shown its screen. */
async function updates(home: string) {
  const { VERSION } = await import("./platform/version.ts");
  const { endTrial, realExe } = await import("./update/folder.ts");
  const { NOTE_VAR, noteText } = await import("./update/note.ts");
  const { createUpdater } = await import("./update/updater.ts");
  const notice = noteText(process.env[NOTE_VAR]);
  // Not for what this Rig starts.
  delete process.env[NOTE_VAR];
  return {
    updateNotice: notice,
    onScreen: () => endTrial(home, realExe(process.execPath)),
    updater: (o: Pick<Parameters<typeof createUpdater>[0], "mode" | "onChange" | "log">) =>
      createUpdater({ ...o, home, current: VERSION, supervisor: process.ppid }),
  };
}
