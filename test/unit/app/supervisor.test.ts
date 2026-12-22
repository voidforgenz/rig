import { describe, expect, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import { existsSync, writeFileSync } from "node:fs";
import {
  childCommand,
  RELOAD_EXIT,
  relaySignals,
  supervise,
  superviseMain,
} from "../../../src/app/supervisor.ts";
import { selfCommand } from "../../../src/platform/self.ts";

/** A fake child per spawn: exits with the next code, after writing a run id when reloading. */
function harness(codes: number[], runIds: Array<string | undefined> = []) {
  const envs: Array<Record<string, string>> = [];
  let saved: string | undefined;
  const spawn = (env: Record<string, string>) => {
    envs.push(env);
    const code = codes.shift() ?? 0;
    if (code === RELOAD_EXIT) saved = runIds.shift();
    return { exited: Promise.resolve(code), kill: () => {} };
  };
  const reloadFile = {
    path: "/tmp/rig-reload-test",
    take: () => {
      const id = saved;
      saved = undefined;
      return id;
    },
  };
  return { envs, spawn, reloadFile };
}

test("a normal exit ends the supervisor with the child's code", async () => {
  const h = harness([3]);
  expect(await supervise(h)).toBe(3);
  expect(h.envs).toHaveLength(1);
  expect(h.envs[0]).toEqual({ RIG_SUPERVISED: "1", RIG_RELOAD_FILE: "/tmp/rig-reload-test" });
});

test("the reload code starts a fresh child that restores the saved run", async () => {
  const h = harness([RELOAD_EXIT, RELOAD_EXIT, 0], ["run-1", "run-2"]);
  expect(await supervise(h)).toBe(0);
  expect(h.envs.map((e) => e.RIG_RESTORE_RUN)).toEqual([undefined, "run-1", "run-2"]);
});

describe("updates", () => {
  /** Gives each start its env, and undoes the exits listed. */
  const installer = (envs: Array<Record<string, string>>, undoes: number[]) => {
    const ends: number[] = [];
    let left = undoes;
    return {
      ends,
      before: async () => envs.shift() ?? {},
      after: (code: number) => {
        ends.push(code);
        const undone = left.includes(code);
        left = left.filter((c) => c !== code);
        return undone;
      },
      stop: () => {},
    };
  };

  test("the installer runs before every start, and what it says reaches that Rig alone", async () => {
    const h = harness([RELOAD_EXIT, 0], ["run-1"]);
    const i = installer([{}, { RIG_UPDATE_NOTE: "updated" }], []);
    expect(await supervise({ ...h, installer: i })).toBe(0);
    expect(h.envs.map((e) => [e.RIG_RESTORE_RUN, e.RIG_UPDATE_NOTE])).toEqual([
      [undefined, undefined],
      ["run-1", "updated"],
    ]);
    expect(i.ends).toEqual([RELOAD_EXIT, 0]);
  });

  test("a signal during an update ends Rig instead of starting it", async () => {
    const h = harness([0]);
    let ended: number | undefined;
    const slow = {
      ...installer([], []),
      before: async () => {
        ended = 129;
        return {};
      },
    };
    expect(await supervise({ ...h, installer: slow, ended: () => ended })).toBe(129);
    expect(h.envs).toEqual([]);
  });

  test("after a version is undone Rig starts again with the same tabs", async () => {
    const h = harness([RELOAD_EXIT, 1, 0], ["run-1"]);
    expect(await supervise({ ...h, installer: installer([], [1]) })).toBe(0);
    expect(h.envs.map((e) => e.RIG_RESTORE_RUN)).toEqual([undefined, "run-1", "run-1"]);
  });

  test("a version the system won't even start is undone; without an update that still throws", async () => {
    const h = harness([0]);
    let refuse = true;
    const spawn = (env: Record<string, string>) => {
      if (!refuse) return h.spawn(env);
      refuse = false;
      throw new Error("ENOEXEC");
    };
    expect(await supervise({ ...h, spawn, installer: installer([], [126]) })).toBe(0);
    refuse = true;
    await expect(supervise({ ...h, spawn, installer: installer([], []) })).rejects.toThrow(
      "ENOEXEC",
    );
  });
});

describe("relaySignals", () => {
  function relay(platform: NodeJS.Platform) {
    const kills: string[] = [];
    const proc = new EventEmitter();
    const child = {
      exited: new Promise<number>(() => {}),
      kill: (s: string) => void kills.push(s),
    };
    relaySignals(proc as unknown as NodeJS.Process, () => child, platform);
    return { proc, kills };
  }

  test("darwin passes TERM and HUP to the child and swallows INT", () => {
    const { proc, kills } = relay("darwin");
    expect(proc.eventNames()).toEqual(["SIGTERM", "SIGHUP", "SIGINT"]);
    for (const s of ["SIGTERM", "SIGHUP", "SIGINT"]) proc.emit(s);
    expect(kills).toEqual(["SIGTERM", "SIGHUP"]);
  });

  test("win32 kills nothing: the child gets the console events itself, and kill() would end it at once", () => {
    const { proc, kills } = relay("win32");
    expect(proc.eventNames()).toEqual(["SIGTERM", "SIGHUP", "SIGBREAK", "SIGINT"]);
    for (const s of ["SIGTERM", "SIGHUP", "SIGBREAK", "SIGINT"]) proc.emit(s);
    expect(kills).toEqual([]);
  });
});

test("a signal with no child to get it is kept, on every system", () => {
  for (const platform of ["darwin", "win32"] as const) {
    const proc = new EventEmitter();
    const missed: number[] = [];
    relaySignals(
      proc as unknown as NodeJS.Process,
      () => undefined,
      platform,
      (code) => void missed.push(code),
    );
    for (const s of ["SIGTERM", "SIGHUP", "SIGINT"]) proc.emit(s);
    expect(missed).toEqual([143, 129, 130]);
  }
});

describe("childCommand", () => {
  test("defaults to selfCommand, with Rig's arguments after it", () => {
    const self = selfCommand();
    expect(childCommand(["--x"])).toEqual([self.command, ...self.args, "--x"]);
  });

  test("from source: Bun, main.ts, then the arguments", () => {
    expect(childCommand(["a"], { command: "/bin/bun", args: ["/src/main.ts"] })).toEqual([
      "/bin/bun",
      "/src/main.ts",
      "a",
    ]);
  });

  test("compiled: the binary, then the arguments", () => {
    expect(childCommand(["a"], selfCommand(true, "/opt/rig"))).toEqual(["/opt/rig", "a"]);
  });
});

test("a reload without a saved run id starts fresh", async () => {
  const h = harness([RELOAD_EXIT, 0], [undefined]);
  expect(await supervise(h)).toBe(0);
  expect(h.envs[1]?.RIG_RESTORE_RUN).toBeUndefined();
});

test("superviseMain restarts Rig with the run id left in the reload file, and clears the file", async () => {
  const signals = ["SIGTERM", "SIGHUP", "SIGBREAK", "SIGINT"] as const;
  const before = signals.map((s) => process.listeners(s));
  const leaves = [" run-1\n", "", undefined, undefined];
  const restored: Array<string | undefined> = [];
  const commands: unknown[] = [];
  let file = "";
  const spawn = spyOn(Bun, "spawn").mockImplementation(((
    command: string[],
    options: { env: Record<string, string> },
  ) => {
    file = options.env.RIG_RELOAD_FILE ?? "";
    expect(existsSync(file)).toBe(false);
    commands.push(command);
    restored.push(options.env.RIG_RESTORE_RUN);
    expect(options.env.PATH).toBe(process.env.PATH ?? "");
    const id = leaves[restored.length - 1];
    if (id !== undefined) writeFileSync(file, id);
    return { exited: Promise.resolve(restored.length < 4 ? RELOAD_EXIT : 7), kill: () => {} };
  }) as unknown as typeof Bun.spawn);
  try {
    expect(await superviseMain(["--x"])).toBe(7);
  } finally {
    spawn.mockRestore();
    signals.forEach((s, i) => {
      for (const l of process.listeners(s)) if (!before[i]?.includes(l)) process.off(s, l);
    });
  }
  // An empty file and a missing one both start fresh.
  expect(restored).toEqual([undefined, "run-1", undefined, undefined]);
  expect(commands).toEqual(Array(4).fill(childCommand(["--x"])));
  expect(existsSync(file)).toBe(false);
});
