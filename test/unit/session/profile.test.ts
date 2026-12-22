import { describe, expect, test } from "bun:test";
import { claudeEnv, localEnv, sideEnv } from "../../../src/session/profile.ts";

describe("claude profile env", () => {
  test("turns on the task and artifact tools and keeps the rest of the environment", () => {
    expect(claudeEnv({ PATH: "/bin" })).toEqual({
      PATH: "/bin",
      CLAUDE_CODE_ENABLE_TODO_TOOLS: "1",
      CLAUDE_CODE_ARTIFACT: "1",
    });
  });

  test("the side adapter opts out of session hooks; a tab's adapter doesn't", () => {
    expect(sideEnv({ PATH: "/bin" })).toEqual({
      PATH: "/bin",
      CLAUDE_CODE_ENABLE_TODO_TOOLS: "1",
      CLAUDE_CODE_ARTIFACT: "1",
      RIG_SIDE_SESSION: "1",
    });
    expect(claudeEnv({ PATH: "/bin" })).not.toHaveProperty("RIG_SIDE_SESSION");
  });
});

describe("local profile env", () => {
  const env = localEnv(
    { PATH: "/bin", ANTHROPIC_API_KEY: "sk-real", ANTHROPIC_MODEL: "opus" },
    {
      configDir: "/h/.rig/local-claude",
      baseUrl: "http://127.0.0.1:5123",
      key: "k-secret",
      model: "unsloth~qwen3.6-35b-a3b-gguf~ud-q4_k_m",
    },
  );

  test("points Claude Code at the runner with its key, the model alias and the config dir", () => {
    expect(env).toEqual({
      PATH: "/bin",
      ANTHROPIC_BASE_URL: "http://127.0.0.1:5123",
      ANTHROPIC_AUTH_TOKEN: "k-secret",
      ANTHROPIC_API_KEY: "",
      CLAUDE_CONFIG_DIR: "/h/.rig/local-claude",
      ANTHROPIC_MODEL: "unsloth~qwen3.6-35b-a3b-gguf~ud-q4_k_m",
    });
  });

  test("a real API key never reaches the local adapter", () => {
    expect(JSON.stringify(env)).not.toContain("sk-real");
  });
});
