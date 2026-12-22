import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askClaude, CallFailed } from "../../../src/housekeeping/model.ts";

/** A `claude` that runs `script`, in a folder of its own. */
function fake(script: string) {
  const cwd = mkdtempSync(join(tmpdir(), "rig-ask-"));
  const path = join(cwd, "claude");
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
  return { cwd, path };
}
const env = { PATH: process.env.PATH };
const q = (signal = new AbortController().signal) => ({
  system: "be brief",
  prompt: "the session's text",
  maxUsd: 0.05,
  signal,
});
const failure = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (e: unknown) => e,
  );

test.skipIf(process.platform === "win32")(
  "the call is locked down, and the text goes over stdin",
  async () => {
    const claude = fake(
      `printf '%s|' "$@" > args; cat > stdin; echo '{"result":"hi","total_cost_usd":0.002}'`,
    );
    expect(await askClaude({ ...claude, env })(q())).toEqual({ text: "hi", usd: 0.002 });
    const args = readFileSync(join(claude.cwd, "args"), "utf8");
    expect(args).toBe(
      "-p|--model|haiku|--output-format|json|--safe-mode|--tools||--strict-mcp-config|--no-session-persistence|--max-budget-usd|0.0500|--system-prompt|be brief|",
    );
    expect(readFileSync(join(claude.cwd, "stdin"), "utf8")).toBe("the session's text");
  },
);

test.skipIf(process.platform === "win32")("a failure keeps its reason and its cost", async () => {
  const paid = fake(
    `echo '{"is_error":true,"result":"Usage limit","total_cost_usd":0.01}'; exit 1`,
  );
  const a = await failure(askClaude({ ...paid, env })(q()));
  expect(a).toBeInstanceOf(CallFailed);
  expect(a).toMatchObject({ message: "Usage limit", usd: 0.01 });
  const old = fake("echo \"error: unknown option '--safe-mode'\" >&2; exit 1");
  expect(await failure(askClaude({ ...old, env })(q()))).toMatchObject({
    message: "error: unknown option '--safe-mode'",
    usd: 0,
  });
});

test.skipIf(process.platform === "win32")(
  "stopping it, or waiting too long, ends the process",
  async () => {
    const slow = fake("sleep 5; touch finished");
    const stop = new AbortController();
    const work = failure(askClaude({ ...slow, env })(q(stop.signal)));
    await Bun.sleep(50);
    stop.abort();
    expect(await work).toMatchObject({ message: "stopped" });
    const late = askClaude({ ...slow, env, timeoutMs: 50 })(q());
    expect(await failure(late)).toMatchObject({ message: "no answer in time" });
    expect(existsSync(join(slow.cwd, "finished"))).toBe(false);
  },
);

test("a claude that isn't there costs nothing", async () => {
  const missing = askClaude({ cwd: tmpdir(), path: join(tmpdir(), "no-such-claude"), env });
  expect(await failure(missing(q()))).toMatchObject({ usd: 0 });
});
