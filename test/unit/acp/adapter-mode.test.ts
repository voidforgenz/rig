import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { adapterSetup } from "../../../src/acp/adapter-mode.ts";
import { selfCommand } from "../../../src/platform/self.ts";

type Resolve = NonNullable<Parameters<typeof adapterSetup>[1]>;
const policy = (env: Record<string, string>) =>
  (async () => ({ effective: { env } })) as unknown as Resolve;

test("adapter mode's SDK import is the adapter's own copy", () => {
  const src = join(import.meta.dir, "..", "..", "..", "src", "acp");
  const adapterDir = dirname(Bun.resolveSync("@agentclientprotocol/claude-agent-acp", src));
  const fromRig = realpathSync(Bun.resolveSync("@anthropic-ai/claude-agent-sdk", src));
  const fromAdapter = realpathSync(Bun.resolveSync("@anthropic-ai/claude-agent-sdk", adapterDir));
  expect(fromRig).toBe(fromAdapter);
  const adapterPkg = JSON.parse(readFileSync(join(adapterDir, "..", "package.json"), "utf8"));
  const sdkPkg = JSON.parse(readFileSync(join(dirname(fromRig), "package.json"), "utf8"));
  expect(sdkPkg.version).toBe(adapterPkg.dependencies["@anthropic-ai/claude-agent-sdk"]);
});

describe("adapterSetup", () => {
  test("a policy source that did not load is named on stderr", async () => {
    const resolve = (async () => ({
      effective: { env: {} },
      machinePolicy: { didNotLoad: ["profile", "file"] },
    })) as unknown as Resolve;
    const lines: string[] = [];
    const quiet = console.error;
    console.error = (...args: unknown[]) => lines.push(args.join(" "));
    try {
      await adapterSetup({}, resolve);
    } finally {
      console.error = quiet;
    }
    expect(lines).toEqual([
      "Managed settings did not load from the macOS MDM profile, the managed-settings file: its env vars are not applied. Restart the agent to read it again.",
    ]);
  });

  test("drops RIG_ADAPTER so Claude Code's tools never see it, and applies the policy env", async () => {
    const env: Record<string, string | undefined> = { RIG_ADAPTER: "1", KEEP: "yes" };
    await adapterSetup(env, policy({ FROM_POLICY: "on" }));
    expect(env).toEqual({ KEEP: "yes", FROM_POLICY: "on" });
  });

  test("a policy that fails to load leaves the env as it was, flag dropped", async () => {
    const env: Record<string, string | undefined> = { RIG_ADAPTER: "1" };
    const failing = (async () => {
      throw new Error("EMFILE");
    }) as unknown as Resolve;
    const quiet = console.error;
    console.error = () => {};
    try {
      await adapterSetup(env, failing);
    } finally {
      console.error = quiet;
    }
    expect(env).toEqual({});
  });
});

test("main.ts with RIG_ADAPTER=1 serves ACP on stdout and nothing else", async () => {
  const { command, args } = selfCommand();
  const home = mkdtempSync(join(tmpdir(), "rig-adapter-mode-"));
  // A minimal env: a temp HOME and a stub claude, so the user's Claude Code and settings never run.
  const stub = join(home, "claude");
  writeFileSync(stub, '#!/bin/sh\necho "2.1.337 (Claude Code)"\n');
  chmodSync(stub, 0o755);
  const child = Bun.spawn([command, ...args], {
    cwd: home,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      RIG_HOME: home,
      RIG_ADAPTER: "1",
      CLAUDE_CODE_EXECUTABLE: stub,
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  child.stdin.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: 1, clientCapabilities: {} },
    })}\n`,
  );
  await child.stdin.flush();

  const reader = child.stdout.getReader();
  let text = "";
  while (!text.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  child.stdin.end();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  expect(await child.exited).toBe(0);

  const lines = text.split("\n").filter((l) => l !== "");
  const messages = lines.map((l) => JSON.parse(l));
  const reply = messages.find((m) => m.id === 1);
  expect(reply?.result.protocolVersion).toBe(1);
  expect(reply?.result.agentInfo.name).toBe("@agentclientprotocol/claude-agent-acp");
}, 20_000);
