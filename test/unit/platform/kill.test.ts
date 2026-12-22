import { describe, expect, test } from "bun:test";
import { type KillDeps, killTree, spawnOptions } from "../../../src/platform/kill.ts";

const PID = 4242;

/** A child that exits when `exit()` is called, and logs what was done to it into `events`. */
function harness(platform: NodeJS.Platform, o: { exitsOnStdinClose?: boolean } = {}) {
  const events: string[] = [];
  const started = Date.now();
  const at = () => Date.now() - started;
  let alive = true;
  let exit: () => void = () => {};
  const exited = new Promise<void>((resolve) => {
    exit = () => {
      if (!alive) return;
      alive = false;
      events.push("exited");
      resolve();
    };
  });
  const child = {
    pid: PID,
    exited,
    closeStdin: () => {
      events.push("stdin closed");
      if (o.exitsOnStdinClose) exit();
    },
  };
  const times: Record<string, number> = {};
  const notes: string[] = [];
  const deps: KillDeps = {
    platform,
    kill: (pid, signal) => {
      events.push(`kill ${pid} ${signal}`);
      times[`kill ${signal}`] ??= at();
      if (!alive) throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
    },
    note: (message) => void notes.push(message),
  };
  /** taskkill: logs its command line, then ends with what `outcome` returns (never, if it never does). */
  const taskkill = (outcome: () => number | Promise<number> = () => 0) => {
    deps.run = (cmd, args) => {
      events.push([cmd, ...args].join(" "));
      times.run = at();
      return {
        exited: Promise.resolve().then(outcome),
        kill: () => void events.push("taskkill killed"),
      };
    };
  };
  taskkill();
  return { child, deps, events, exit, times, at, notes, taskkill };
}

describe("killTree on win32", () => {
  test("a child that exits on stdin close is not swept: its pid may already be someone else's", async () => {
    const h = harness("win32", { exitsOnStdinClose: true });
    await killTree(h.child, 300, h.deps);
    expect(h.events).toEqual(["stdin closed", "exited"]);
    expect(h.at()).toBeLessThan(150);
    expect(h.notes).toEqual([]);
  });

  test("stdin first, the grace honoured, then taskkill sweeps the tree; resolves on exit", async () => {
    const h = harness("win32");
    h.taskkill(() => {
      setTimeout(h.exit, 20); // taskkill ends it; the exit event follows
      return 0;
    });
    await killTree(h.child, 200, h.deps);
    expect(h.events).toEqual(["stdin closed", "taskkill /T /F /PID 4242", "exited"]);
    expect(h.times.run).toBeGreaterThanOrEqual(190);
    expect(h.notes).toEqual([]);
  });

  test("taskkill failing because the child is already gone is not an error and leaves no note", async () => {
    const h = harness("win32");
    h.taskkill(() => {
      h.exit(); // it exited on its own just as the grace ran out
      return 128;
    });
    await killTree(h.child, 50, h.deps);
    expect(h.events).toEqual(["stdin closed", "taskkill /T /F /PID 4242", "exited"]);
    expect(h.notes).toEqual([]);
  });

  test("when taskkill fails and the child still runs, it is noted and terminated directly", async () => {
    const h = harness("win32");
    h.taskkill(() => 1); // e.g. access denied
    const kill = h.deps.kill;
    h.deps.kill = (pid, signal) => {
      kill?.(pid, signal);
      h.exit();
    };
    await killTree(h.child, 50, h.deps);
    expect(h.events).toEqual([
      "stdin closed",
      "taskkill /T /F /PID 4242",
      "kill 4242 SIGKILL",
      "exited",
    ]);
    expect(h.notes).toEqual(["rig: taskkill /T /F /PID 4242 failed (exit code 1)"]);
  });

  test("a taskkill that never finishes is killed after the grace, and the stop still ends", async () => {
    const h = harness("win32");
    h.taskkill(() => new Promise<number>(() => {}));
    const kill = h.deps.kill;
    h.deps.kill = (pid, signal) => {
      kill?.(pid, signal);
      h.exit();
    };
    await killTree(h.child, 50, h.deps);
    expect(h.events).toEqual([
      "stdin closed",
      "taskkill /T /F /PID 4242",
      "taskkill killed",
      "kill 4242 SIGKILL",
      "exited",
    ]);
    expect(h.notes).toEqual(["rig: taskkill /T /F /PID 4242 did not finish in 50 ms"]);
    expect(h.at()).toBeLessThan(400);
  });

  test("a child that survives taskkill and TerminateProcess does not hold the stop forever", async () => {
    const h = harness("win32");
    h.taskkill(() => 1);
    h.deps.kill = (pid, signal) => {
      h.events.push(`kill ${pid} ${signal}`);
      throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    };
    await killTree(h.child, 50, h.deps);
    expect(h.events).toEqual(["stdin closed", "taskkill /T /F /PID 4242", "kill 4242 SIGKILL"]);
    expect(h.notes).toEqual([
      "rig: taskkill /T /F /PID 4242 failed (exit code 1)",
      "rig: process 4242 did not exit; it may still be running",
    ]);
    expect(h.at()).toBeLessThan(400);
  });

  test("called again after the child exited, it runs no taskkill", async () => {
    const h = harness("win32", { exitsOnStdinClose: true });
    await killTree(h.child, 50, h.deps);
    await killTree(h.child, 50, h.deps);
    expect(h.events).toEqual(["stdin closed", "exited", "stdin closed"]);
  });

  test("never signals a process group", async () => {
    const h = harness("win32");
    h.taskkill(() => {
      h.exit();
      return 0;
    });
    await killTree(h.child, 20, h.deps);
    expect(h.events.filter((e) => e.startsWith("kill"))).toEqual([]);
  });
});

describe("killTree on darwin and linux", () => {
  test("TERM to the group, probe until it is empty, then KILL; stdin untouched", async () => {
    for (const platform of ["darwin", "linux"] as const) {
      const h = harness(platform);
      const kill = h.deps.kill;
      h.deps.kill = (pid, signal) => {
        kill?.(pid, signal);
        if (signal === "SIGTERM") h.exit();
      };
      await killTree(h.child, 300, h.deps);
      expect(h.events).toEqual([
        "kill -4242 SIGTERM",
        "exited",
        "kill -4242 0",
        "kill -4242 SIGKILL",
      ]);
      expect(h.at()).toBeLessThan(150);
    }
  });

  test("a leader still alive gets the group KILLed when the grace runs out", async () => {
    const h = harness("darwin");
    const kill = h.deps.kill;
    h.deps.kill = (pid, signal) => {
      kill?.(pid, signal);
      if (signal === "SIGKILL") h.exit();
    };
    await killTree(h.child, 200, h.deps);
    expect(h.events).toEqual(["kill -4242 SIGTERM", "kill -4242 SIGKILL", "exited"]);
    expect(h.times["kill SIGKILL"]).toBeGreaterThanOrEqual(190);
  });

  test("after the leader exits, the rest of the group is probed until empty or out of grace", async () => {
    const h = harness("darwin");
    let helpers = 3; // probes that still find the group alive
    h.deps.kill = (pid, signal) => {
      h.events.push(`kill ${pid} ${signal}`);
      if (signal === "SIGTERM") h.exit();
      if (signal === 0 && helpers-- <= 0) throw new Error("ESRCH");
    };
    await killTree(h.child, 1000, h.deps);
    expect(h.events).toEqual([
      "kill -4242 SIGTERM",
      "exited",
      "kill -4242 0",
      "kill -4242 0",
      "kill -4242 0",
      "kill -4242 0",
      "kill -4242 SIGKILL",
    ]);
    expect(h.at()).toBeLessThan(500);
  });
});

describe("spawnOptions", () => {
  test("its own process group on darwin and linux, a hidden window in Rig's console on win32", () => {
    expect(spawnOptions("darwin")).toEqual({ detached: true });
    expect(spawnOptions("linux")).toEqual({ detached: true });
    expect(spawnOptions("win32")).toEqual({ windowsHide: true });
  });
});
