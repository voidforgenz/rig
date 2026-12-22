#!/usr/bin/env bun
/**
 * `bun run smoke:runner`: a manual check of the real runner with the user's real config
 * and `~/.rig`. Waits for ready, then checks both APIs with the key, that a request without the key
 * is refused, that one model swap works, that an unknown model name is rejected rather than served
 * by a fallback, and that stopping leaves no llama-server behind. Never prints the key.
 * Not part of the gates: it downloads and loads real models.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/persist/config.ts";
import { alias } from "../src/runner/model-id.ts";
import { createRunner, type RunnerState } from "../src/runner/runner.ts";

const home = join(homedir(), ".rig");
const { config, warnings } = loadConfig(join(home, "config.toml"));
for (const w of warnings) console.log(`config: ${w}`);

let failed = 0;
const check = (ok: boolean, line: string) => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${line}`);
};

const runner = createRunner({
  home,
  observer: config.observer.model,
  locals: config.local.models,
});

let lastShown = "";
const show = (s: RunnerState) => {
  const line = s.phase === "downloading" ? `downloading ${s.what} ${s.percent}%` : s.phase;
  if (line === lastShown) return;
  lastShown = line;
  console.log(`runner: ${line}`);
};
runner.subscribe(show);
show(runner.state());

const waitReady = () =>
  new Promise<Extract<RunnerState, { phase: "ready" }> | string>((resolve) => {
    const settle = (s: RunnerState) => {
      if (s.phase === "ready") resolve(s);
      else if (s.phase === "stopped") resolve(s.reason);
    };
    settle(runner.state());
    runner.subscribe(settle);
  });

const post = (
  baseUrl: string,
  path: string,
  body: unknown,
  headers: Record<string, string>,
  timeoutMs = 600_000,
) =>
  fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });

const run = async () => {
  const ready = await waitReady();
  if (typeof ready === "string") {
    check(false, `runner became ready (stopped: ${ready})`);
    return;
  }
  check(true, "runner became ready");
  const { baseUrl, key } = ready;
  const auth = { authorization: `Bearer ${key}` };
  const observerAlias = alias(config.observer.model);
  const localAliases = config.local.models.map((m) => alias(m.id));

  const withKey = await fetch(`${baseUrl}/models`, { headers: auth });
  const listed = withKey.ok
    ? (((await withKey.json()) as { data?: { id: string }[] }).data?.map((m) => m.id) ?? [])
    : [];
  const wanted = [observerAlias, ...localAliases];
  const missing = wanted.filter((a) => !listed.includes(a));
  check(
    withKey.status === 200 && missing.length === 0,
    `/models with the key: ${withKey.status}, lists ${wanted.length - missing.length}/${wanted.length} aliases${missing.length ? ` (missing: ${missing.join(", ")})` : ""}`,
  );

  const noKeyModels = await fetch(`${baseUrl}/models`);
  check(noKeyModels.status === 401, `/models without the key: ${noKeyModels.status} (want 401)`);

  const noKeyChat = await post(
    baseUrl,
    "/v1/chat/completions",
    { model: observerAlias, messages: [{ role: "user", content: "hi" }], max_tokens: 4 },
    {},
  );
  check(
    noKeyChat.status === 401,
    `/v1/chat/completions without the key: ${noKeyChat.status} (want 401)`,
  );

  try {
    const reply = await runner.client().chat({
      model: observerAlias,
      system: "Answer in JSON.",
      user: 'Reply with {"ok": true}.',
      format: {
        type: "object",
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
      },
    });
    check(reply.length > 0, `observer chat via the runner client answered (${reply.length} chars)`);
  } catch (error) {
    check(false, `observer chat via the runner client: ${(error as Error).message}`);
  }

  let firstLocal: string | undefined;
  for (const m of config.local.models) {
    if ((await runner.modelStatus(m.id)).downloaded) {
      firstLocal = m.id;
      break;
    }
  }
  if (!firstLocal) {
    check(false, "a downloaded local model exists to test the swap (none downloaded)");
  } else {
    const started = performance.now();
    try {
      const res = await post(
        baseUrl,
        "/v1/messages",
        {
          model: alias(firstLocal),
          max_tokens: 16,
          messages: [{ role: "user", content: "Say hi." }],
        },
        { ...auth, "x-api-key": key, "anthropic-version": "2023-06-01" },
      );
      const secs = ((performance.now() - started) / 1000).toFixed(1);
      const body = (await res.json()) as { content?: { type: string; text?: string }[] };
      const answered = res.status === 200 && (body.content?.length ?? 0) > 0;
      check(
        answered,
        `/v1/messages to ${alias(firstLocal)} (forces a swap): ${res.status}, took ${secs}s`,
      );
    } catch (error) {
      check(false, `/v1/messages to ${alias(firstLocal)}: ${(error as Error).message}`);
    }
  }

  const unknown = await post(
    baseUrl,
    "/v1/chat/completions",
    {
      model: "rig-smoke-no-such-model",
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 4,
    },
    auth,
  );
  check(
    unknown.status >= 400 && unknown.status < 500,
    `unknown model name rejected: status ${unknown.status} (no silent fallback)`,
  );
};

try {
  await run();
} catch (error) {
  check(false, `unexpected error: ${(error as Error).message}`);
}

await runner.stop();
const left = Bun.spawnSync(["pgrep", "-f", join(home, "bin")]);
const pids = new TextDecoder().decode(left.stdout).trim();
check(
  pids === "",
  `no llama-server from ~/.rig/bin remains after stop${pids ? ` (pids: ${pids.split("\n").join(", ")})` : ""}`,
);

process.exit(failed === 0 ? 0 : 1);
