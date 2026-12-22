/**
 * Adapter mode: `rig` started with RIG_ADAPTER=1 is the claude-agent-acp child (selfCommand), so
 * Rig needs no separate adapter entry on disk. The set-up is copied from
 * claude-agent-acp 0.116.0 `dist/index.js` (its non-`--cli` branch, with `managed-policy.js`, which
 * the package does not export); recheck it on upgrade.
 *
 * Not copied: the `--cli` branch (run the wrapped Claude CLI), `--version`/`-v`, and the
 * `CLAUDE_AGENT_LOGS` file logger (Rig keeps the adapter's stderr), and ACP v2 with its
 * `CLAUDE_AGENT_ACP_PROTOCOL` (Rig speaks v1).
 * Added: RIG_ADAPTER is dropped from the env, and a prompt can be taken back (`take-back.ts`).
 */
import { Readable, Writable } from "node:stream";
import { ndJsonStream } from "@agentclientprotocol/sdk/unstable";
// Deliberately the adapter's own SDK copy, not a dependency of Rig's: the adapter does not export
// `applyManagedPolicyEnv`, and a second pin could resolve to another copy. adapter-mode.test.ts
// fails if the two resolutions ever split.
import { resolveSettings } from "@anthropic-ai/claude-agent-sdk";
import { type AdapterAgent, adapterApp } from "./take-back.ts";

/**
 * Drops RIG_ADAPTER (the adapter hands its env to Claude Code, whose Bash tool would pass it to a
 * `rig` started there), then applies the managed-policy env like the adapter's
 * `applyManagedPolicyEnv`: best effort, a failed read leaves the env as it was.
 */
export async function adapterSetup(
  env: Record<string, string | undefined> = process.env,
  resolve: typeof resolveSettings = resolveSettings,
): Promise<void> {
  delete env.RIG_ADAPTER;
  let policy: Awaited<ReturnType<typeof resolveSettings>>;
  try {
    policy = await resolve({ settingSources: [] });
  } catch (error) {
    console.error("Failed to resolve managed policy settings:", error);
    return;
  }
  const unloaded = policy.machinePolicy?.didNotLoad;
  if (unloaded && unloaded.length > 0) {
    const named = unloaded.map((kind) => POLICY_SOURCES[kind] ?? kind).join(", ");
    console.error(
      `Managed settings did not load from ${named}: its env vars are not applied. ` +
        "Restart the agent to read it again.",
    );
  }
  for (const [key, value] of Object.entries(policy.effective.env ?? {})) {
    env[key] = value;
  }
}

/** The machine policy sources that `machinePolicy.didNotLoad` names (managed-policy.js). */
const POLICY_SOURCES: Record<string, string> = {
  profile: "the macOS MDM profile",
  registry: "the Windows registry policy",
  file: "the managed-settings file",
};

/** Serves ACP on stdio until the connection closes. stdout carries only the protocol. */
export async function serveAdapter(): Promise<void> {
  console.log = console.error;
  console.info = console.error;
  console.warn = console.error;
  console.debug = console.error;
  process.on("unhandledRejection", (reason, promise) => {
    console.error("Unhandled Rejection at:", promise, "reason:", reason);
  });
  await adapterSetup();
  let agent: AdapterAgent | undefined;
  const connection = adapterApp((created) => {
    agent = created;
  }).connect(
    ndJsonStream(
      Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
      Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
    ),
  );
  const shutdown = async () => {
    await agent?.dispose().catch((err: unknown) => {
      console.error("Error during cleanup:", err);
    });
    process.exit(0);
  };
  void connection.closed.then(shutdown);
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  process.stdin.resume();
}
