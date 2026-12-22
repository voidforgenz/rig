import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type Connect, launchAdapter } from "../../../src/acp/client.ts";
import {
  type AdapterProcess,
  adapterCommand,
  adapterEnv,
  spawnProcess,
} from "../../../src/acp/process.ts";
import { selfCommand } from "../../../src/platform/self.ts";

const script = join(import.meta.dir, "..", "..", "support", "scripts", "process-group.ts");

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function firstLine(proc: AdapterProcess): Promise<string> {
  const reader = proc.stdout.getReader();
  let text = "";
  while (!text.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  return text.trim();
}

async function until(check: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(10);
  }
}

describe("spawnProcess", () => {
  test("terminate kills the whole process group, grandchildren included", async () => {
    const proc = spawnProcess({
      command: process.execPath,
      args: [script],
      cwd: import.meta.dir,
      env: process.env,
    });
    const grandchild = Number(await firstLine(proc));
    expect(alive(grandchild)).toBe(true);
    await proc.terminate(2000);
    await until(() => !alive(grandchild));
    expect((await proc.exited).signal).toBe("SIGTERM");
  });

  test("a leader that ignores SIGTERM is killed after the grace period", async () => {
    const proc = spawnProcess({
      command: process.execPath,
      args: [script, "stubborn"],
      cwd: import.meta.dir,
      env: process.env,
    });
    const grandchild = Number(await firstLine(proc));
    const started = Date.now();
    await proc.terminate(200);
    expect(Date.now() - started).toBeGreaterThanOrEqual(190);
    expect((await proc.exited).signal).toBe("SIGKILL");
    await until(() => !alive(grandchild));
  });

  test("win32 path on a real child: a failed taskkill is noted in the stderr tail and the child still ends", async () => {
    const path = join(Bun.env.TMPDIR ?? "/tmp", `rig-debug-${process.pid}-${Date.now()}-win.log`);
    const proc = spawnProcess({
      command: process.execPath,
      args: [script, "stubborn"],
      cwd: import.meta.dir,
      env: process.env,
      debugLogPath: path,
      platform: "win32", // no taskkill on this machine: it cannot start
    });
    const grandchild = Number(await firstLine(proc));
    try {
      await proc.terminate(200);
      expect((await proc.exited).signal).toBe("SIGKILL");
      const line = proc.stderrTail().at(-1) ?? "";
      expect(line).toMatch(/^rig: taskkill \/T \/F \/PID \d+ failed \(exit code -1\)$/);
      expect(await Bun.file(path).text()).toContain(line);
    } finally {
      process.kill(grandchild, "SIGKILL"); // no group on this path: the test cleans up its sleep
    }
  });

  test("keeps the last N stderr lines", async () => {
    const proc = spawnProcess({
      command: process.execPath,
      args: [script],
      cwd: import.meta.dir,
      env: process.env,
      tailLines: 3,
    });
    await firstLine(proc);
    await until(() => proc.stderrTail().at(-1) === "log line 5");
    expect(proc.stderrTail()).toEqual(["log line 3", "log line 4", "log line 5"]);
    await proc.terminate();
  });

  test("writes stderr to the debug log when given a path", async () => {
    const path = join(Bun.env.TMPDIR ?? "/tmp", `rig-debug-${process.pid}-${Date.now()}.log`);
    const proc = spawnProcess({
      command: process.execPath,
      args: [script],
      cwd: import.meta.dir,
      env: process.env,
      debugLogPath: path,
    });
    await firstLine(proc);
    await until(() => proc.stderrTail().length === 5);
    await proc.terminate();
    expect(await Bun.file(path).text()).toContain("log line 5");
  });

  test("a command that cannot start reports an error instead of throwing", async () => {
    const proc = spawnProcess({
      command: "/nonexistent/rig-adapter",
      args: [],
      cwd: import.meta.dir,
      env: process.env,
    });
    const exit = await proc.exited;
    expect(exit.error).toContain("ENOENT");
    await proc.terminate(); // no-op once exited
  });

  test("exit code is reported when the process ends on its own", async () => {
    const proc = spawnProcess({
      command: process.execPath,
      args: ["-e", "process.exit(3)"],
      cwd: import.meta.dir,
      env: process.env,
    });
    expect(await proc.exited).toEqual({ code: 3, signal: null });
  });
});

test("adapterCommand runs Rig itself in adapter mode", () => {
  expect(adapterCommand()).toEqual({ ...selfCommand(), env: { RIG_ADAPTER: "1" } });
});

describe("adapterEnv", () => {
  const control = {
    RIG_SUPERVISED: "1",
    RIG_RELOAD_FILE: "/tmp/rig-reload-1",
    RIG_RESTORE_RUN: "run-1",
  };

  test("drops Rig's own control variables and keeps the rest, RIG_HOME included", () => {
    const env = { ...control, RIG_HOME: "/h", RIG_DEBUG: "1", PATH: "/bin" };
    expect(adapterEnv(env)).toEqual({ RIG_HOME: "/h", RIG_DEBUG: "1", PATH: "/bin" });
    expect(env.RIG_SUPERVISED).toBe("1");
  });

  test("launchAdapter hands the adapter the stripped env", async () => {
    const dump = "process.stderr.write(JSON.stringify(process.env) + '\\n')";
    const fakeConnect = (() => ({
      agent: {},
      signal: new AbortController().signal,
      close: () => {},
    })) as unknown as Connect;
    const link = launchAdapter({
      cwd: import.meta.dir,
      env: { ...control, RIG_HOME: "/h", PATH: process.env.PATH },
      command: { command: process.execPath, args: ["-e", dump], env: { RIG_ADAPTER: "1" } },
    })(fakeConnect);
    await link.exited;
    const seen = JSON.parse(link.stderrTail().join("")) as Record<string, string>;
    expect(seen.RIG_HOME).toBe("/h");
    expect(seen.RIG_ADAPTER).toBe("1");
    for (const name of Object.keys(control)) expect(seen[name]).toBeUndefined();
  });
});
