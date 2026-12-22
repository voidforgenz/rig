import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { createShutdown, type ShutdownDeps } from "../../../src/session/shutdown.ts";

function harness(overrides: Partial<ShutdownDeps> = {}) {
  const calls: string[] = [];
  const deps: ShutdownDeps = {
    controllers: () => [
      { shutdown: async () => void calls.push("session a") },
      { shutdown: async () => void calls.push("session b") },
    ],
    flushers: [() => void calls.push("flush")],
    destroyRenderer: () => void calls.push("renderer"),
    exit: (code) => void calls.push(`exit ${code}`),
    report: (message) => void calls.push(`report ${message}`),
    deadlineMs: 500,
    ...overrides,
  };
  return { calls, shutdown: createShutdown(deps) };
}

describe("shutdown", () => {
  test("sessions, then flush, then renderer, then exit", async () => {
    const { calls, shutdown } = harness();
    await shutdown.run();
    expect(calls).toEqual(["session a", "session b", "flush", "renderer", "exit 0"]);
  });

  test("waits for the renderer to finish closing before exit", async () => {
    const calls: string[] = [];
    const { shutdown } = harness({
      destroyRenderer: async () => {
        await Bun.sleep(20);
        calls.push("renderer closed");
      },
      exit: (code) => void calls.push(`exit ${code}`),
    });
    await shutdown.run();
    expect(calls).toEqual(["renderer closed", "exit 0"]);
  });

  test("a renderer that never closes does not block exit past the deadline", async () => {
    const calls: string[] = [];
    const { shutdown } = harness({
      destroyRenderer: () => new Promise(() => {}),
      exit: (code) => void calls.push(`exit ${code}`),
      deadlineMs: 50,
    });
    await shutdown.run();
    expect(calls).toEqual(["exit 0"]);
  });

  test("the services stop beside the sessions and exit waits for them after the renderer", async () => {
    const { calls, shutdown } = harness({
      stopServices: async () => {
        calls.push("server stopping");
        await Bun.sleep(30);
        calls.push("server stopped");
      },
    });
    await shutdown.run();
    expect(calls).toEqual([
      "server stopping",
      "session a",
      "session b",
      "flush",
      "renderer",
      "server stopped",
      "exit 0",
    ]);
  });

  test("a server that never stops does not hold exit past its deadline; a throwing one is ignored", async () => {
    const hung = harness({ stopServices: () => new Promise(() => {}), servicesDeadlineMs: 60 });
    const started = Date.now();
    await hung.shutdown.run();
    expect(Date.now() - started).toBeLessThan(400);
    expect(hung.calls.at(-1)).toBe("exit 0");
    const broken = harness({
      stopServices: () => {
        throw new Error("kill failed");
      },
    });
    await broken.shutdown.run();
    expect(broken.calls.at(-1)).toBe("exit 0");
  });

  test("runs once however many triggers fire", async () => {
    const { calls, shutdown } = harness();
    await Promise.all([shutdown.run(), shutdown.run(143)]);
    expect(calls.filter((c) => c.startsWith("exit"))).toEqual(["exit 0"]);
  });

  test("a hanging session does not block exit past the deadline", async () => {
    const { calls, shutdown } = harness({
      controllers: () => [{ shutdown: () => new Promise(() => {}) }],
      deadlineMs: 50,
    });
    const started = Date.now();
    await shutdown.run();
    expect(Date.now() - started).toBeLessThan(400);
    expect(calls).toEqual(["flush", "renderer", "exit 0"]);
  });

  test("a failing session or flusher does not stop the rest", async () => {
    const { calls, shutdown } = harness({
      controllers: () => [{ shutdown: async () => Promise.reject(new Error("x")) }],
      flushers: [
        () => {
          throw new Error("disk");
        },
        () => void calls.push("flush 2"),
      ],
    });
    await shutdown.run();
    expect(calls).toEqual(["flush 2", "renderer", "exit 0"]);
  });

  test("crash errors are reported after the renderer is gone", async () => {
    const { calls, shutdown } = harness();
    await shutdown.run(1, new Error("boom"));
    expect(calls.slice(-3)).toEqual(["renderer", "report Rig crashed: boom", "exit 1"]);
  });
});

describe("install", () => {
  test("signals and process errors route into the one path, with conventional exit codes", async () => {
    for (const [event, arg, code] of [
      ["SIGTERM", undefined, "exit 143"],
      ["SIGHUP", undefined, "exit 129"],
      ["uncaughtException", new Error("bad"), "exit 1"],
      ["unhandledRejection", new Error("worse"), "exit 1"],
    ] as const) {
      const { calls, shutdown } = harness();
      const proc = new EventEmitter();
      const uninstall = shutdown.install(proc as unknown as NodeJS.Process);
      proc.emit(event, arg);
      await shutdown.done;
      expect(calls.at(-1)).toBe(code);
      uninstall();
      expect(proc.listenerCount(event)).toBe(0);
    }
  });

  test("the events listened to, per platform: Ctrl+Break (SIGBREAK) only on win32", () => {
    const common = ["SIGTERM", "SIGHUP", "SIGINT", "uncaughtException", "unhandledRejection"];
    for (const [platform, want] of [
      ["darwin", common],
      ["linux", common],
      ["win32", [...common, "SIGBREAK"]],
    ] as const) {
      const proc = new EventEmitter();
      const uninstall = harness().shutdown.install(proc as unknown as NodeJS.Process, platform);
      expect(proc.eventNames()).toEqual([...want]);
      uninstall();
      expect(proc.eventNames()).toEqual([]);
    }
  });

  test("on win32 Ctrl+Break and closing the console window run the shutdown", async () => {
    for (const [event, code] of [
      ["SIGBREAK", "exit 149"],
      ["SIGHUP", "exit 129"],
    ] as const) {
      const { calls, shutdown } = harness();
      const proc = new EventEmitter();
      shutdown.install(proc as unknown as NodeJS.Process, "win32");
      proc.emit(event);
      await shutdown.done;
      expect(calls).toEqual(["session a", "session b", "flush", "renderer", code]);
    }
  });

  test("SIGINT counts as a Ctrl+C press", async () => {
    const { calls, shutdown } = harness();
    const proc = new EventEmitter();
    shutdown.install(proc as unknown as NodeJS.Process);
    proc.emit("SIGINT");
    expect(calls).toEqual([]);
    proc.emit("SIGINT");
    await shutdown.done;
    expect(calls.at(-1)).toBe("exit 0");
  });
});

describe("Ctrl+C twice", () => {
  test("first press arms, a second within 2s quits, a late second re-arms", async () => {
    const { calls, shutdown } = harness();
    expect(shutdown.pressCtrlC(1000)).toBe("armed");
    expect(shutdown.pressCtrlC(3500)).toBe("armed");
    expect(calls).toEqual([]);
    expect(shutdown.pressCtrlC(4000)).toBe("exiting");
    await shutdown.done;
    expect(calls.at(-1)).toBe("exit 0");
  });
});
