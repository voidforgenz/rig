/** The local profile's adapter environment. */

/**
 * Claude Code leaves the task tools off for models outside a built-in list, Opus 5.5 included, so
 * the panel's TASKS section would never fill. It also gates the Artifact tools (claude.ai artifacts)
 * off for SDK entrypoints (`sdk_default_off`) unless CLAUDE_CODE_ARTIFACT is set. Both found in the
 * CLI (SDK 0.3.312), and again in Claude Code 2.1.337 (adapter 0.116.0, SDK 0.3.337): the task-tool
 * gate still ends in `CLAUDE_CODE_ENABLE_TODO_TOOLS`, and the artifact gate still returns
 * `sdk_default_off` unless CLAUDE_CODE_ARTIFACT is set. Not checked: which models the built-in list
 * now holds. Recheck on upgrade.
 */
export function claudeEnv(
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  return { ...env, CLAUDE_CODE_ENABLE_TODO_TOOLS: "1", CLAUDE_CODE_ARTIFACT: "1" };
}

/**
 * The window's side adapter (the `/usage` session and the `/context` forks): the Claude profile,
 * plus `RIG_SIDE_SESSION=1` so a user's own session hooks can skip its sessions. Without it, every
 * closed fork runs that hook, and its session lands in the project's /resume
 * list. Tab adapters never get it.
 */
export function sideEnv(
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  return { ...claudeEnv(env), RIG_SIDE_SESSION: "1" };
}

/**
 * Points Claude Code at Rig's llama-server. `key` is the server's per-run key: it goes into the
 * child's environment only, never argv, logs or the UI. `model` is the runner's alias for the
 * chosen model.
 */
export function localEnv(
  env: Record<string, string | undefined>,
  opts: { configDir: string; baseUrl: string; key: string; model: string },
): Record<string, string | undefined> {
  return {
    ...env,
    ANTHROPIC_BASE_URL: opts.baseUrl,
    ANTHROPIC_AUTH_TOKEN: opts.key,
    ANTHROPIC_API_KEY: "",
    CLAUDE_CONFIG_DIR: opts.configDir,
    ANTHROPIC_MODEL: opts.model,
  };
}
