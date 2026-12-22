import { afterEach, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createKeeper,
  LOOK_MS,
  MAX_PER_DAY,
  MAX_WAITING,
  RETRY_MS,
} from "../../../src/housekeeping/keeper.ts";
import { CallFailed, type Question, type Reply } from "../../../src/housekeeping/model.ts";
import { EXPIRES_MS, housekeepingStore } from "../../../src/persist/housekeeping.ts";

const DAY = 24 * 60 * 60_000;
const PROJECT = "/repo/shop";
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const tab = (n: number, local = false) => ({ sessionId: uuid(n), local });
// Words that share nothing, so no two proposals read as the same one.
const WORDS =
  "amber birch cedar delta ember fjord grove heron indigo jasper kelp lotus maple".split(" ");
const memoryNo = (n: number) => {
  const word = WORDS[n % WORDS.length] ?? "";
  return {
    name: `${word}-rule`,
    type: "project",
    description: ["first", "second", "third", "fourth"].map((w) => `${word}${w}`).join(" "),
    body: `Keep ${word}.`,
  };
};
const answer = (...ns: number[]) => JSON.stringify({ memories: ns.map(memoryNo) });

function setup(options: { home?: string; config?: string; dailyUsd?: number } = {}) {
  const home = options.home ?? mkdtempSync(join(tmpdir(), "rig-hk-"));
  const configDir = options.config ?? mkdtempSync(join(tmpdir(), "rig-hk-claude-"));
  const folder = join(configDir, "projects", "-repo-shop");
  mkdirSync(folder, { recursive: true });
  const store = housekeepingStore(home);
  const asked: Question[] = [];
  const t = { now: new Date(2030, 0, 10, 12).getTime(), busy: false };
  let n = 0;
  let reply: (q: Question) => Promise<Reply> = async () => ({ text: answer(n++), usd: 0.01 });
  const pending: Array<{ run(): void; ms: number }> = [];
  const keeper = createKeeper({
    store,
    configDir,
    env: {},
    project: PROJECT,
    dailyUsd: options.dailyUsd ?? 1,
    busy: () => t.busy,
    warn: () => {},
    now: () => t.now,
    timers: { set: (run, ms) => pending.push({ run, ms }), clear: () => {} },
    ask: (q) => {
      asked.push(q);
      return reply(q);
    },
  });
  closers.push(() => keeper.shutdown());
  const transcript = (i: number) => join(folder, `${uuid(i)}.jsonl`);
  const talk = (i: number, text = "I want prices rounded once, at the very end. ".repeat(8)) =>
    appendFileSync(
      transcript(i),
      `${JSON.stringify({ type: "user", timestamp: new Date(t.now).toISOString(), cwd: PROJECT, message: { content: text } })}\n`,
    );
  return {
    home,
    configDir,
    keeper,
    store,
    asked,
    t,
    pending,
    talk,
    memory: join(folder, "memory"),
    replyWith: (fn: typeof reply) => {
      reply = fn;
    },
    /** A session that was open in a tab, and is closed. */
    finish(i: number, text?: string) {
      keeper.seen([tab(i)]);
      talk(i, text);
      keeper.seen([]);
      // A moment later: what is said next is not in the same instant.
      t.now += 1000;
    },
  };
}

describe("what is read", () => {
  test("nothing before it is turned on: no session noted, no file made, nothing sent", async () => {
    const s = setup();
    s.finish(1);
    await s.keeper.look();
    expect(s.asked).toHaveLength(0);
    expect(existsSync(s.store.dir)).toBe(false);
  });

  test("a session finished before that is never read", async () => {
    const s = setup();
    s.finish(1);
    s.keeper.turnOn();
    await s.keeper.look();
    expect(s.asked).toHaveLength(0);
  });

  test("a session finished while on is read once, with secrets removed", async () => {
    const s = setup();
    s.keeper.turnOn();
    s.keeper.seen([tab(1)]);
    s.talk(1, `the password is hunter2. ${"I want prices rounded once. ".repeat(10)}`);
    await s.keeper.look();
    expect(s.asked).toHaveLength(0); // still open
    s.keeper.seen([]);
    await s.keeper.look();
    await s.keeper.look();
    expect(s.asked).toHaveLength(1);
    expect(s.asked[0]?.prompt).toContain("prices rounded once");
    expect(s.asked[0]?.prompt).not.toContain("hunter2");
    expect(s.keeper.state().waiting.map((p) => p.name)).toEqual(["amber-rule"]);
    expect(s.keeper.state().monthUsd).toBeCloseTo(0.01);
  });

  test("a local tab's session is never noted", async () => {
    const s = setup();
    s.keeper.turnOn();
    s.keeper.seen([tab(1, true)]);
    s.talk(1);
    s.keeper.seen([]);
    await s.keeper.look();
    expect(s.store.sessions()).toEqual([]);
    expect(s.asked).toHaveLength(0);
  });

  test("a session open in another running Rig waits", async () => {
    const s = setup();
    s.keeper.turnOn();
    s.finish(1);
    mkdirSync(join(s.home, "runs"));
    const run = {
      v: 1,
      id: "r",
      cwd: "/",
      pid: process.pid,
      updatedAt: 0,
      tabs: [{ sessionId: uuid(1), earlier: [], lastActiveAt: 0 }],
    };
    const file = join(s.home, "runs", "r.json");
    writeFileSync(file, JSON.stringify({ ...run, startedAt: Date.now() }));
    await s.keeper.look();
    expect(s.asked).toHaveLength(0);
    // The run is over: its process started after the record says it did.
    writeFileSync(file, JSON.stringify({ ...run, pid: 2 ** 30, startedAt: 0 }));
    await s.keeper.look();
    expect(s.asked).toHaveLength(1);
  });

  test("nothing while a turn runs, or while paused", async () => {
    const s = setup();
    s.keeper.turnOn();
    s.finish(1);
    s.t.busy = true;
    await s.keeper.look();
    s.t.busy = false;
    s.keeper.pause(true);
    await s.keeper.look();
    expect(s.asked).toHaveLength(0);
    s.keeper.pause(false);
    await s.keeper.look();
    expect(s.asked).toHaveLength(1);
  });

  test("turning it off stops the call, forgets the sessions and drops a late answer", async () => {
    const s = setup();
    s.keeper.turnOn();
    s.finish(1);
    let late: (r: Reply) => void = () => {};
    s.replyWith(
      () =>
        new Promise((resolve) => {
          late = resolve;
        }),
    );
    const looking = s.keeper.look();
    while (s.asked.length === 0) await Bun.sleep(1);
    s.keeper.turnOff();
    expect(s.asked[0]?.signal.aborted).toBe(true);
    late({ text: answer(1), usd: 0.01 });
    await looking;
    expect(s.store.proposals(s.t.now)).toEqual([]);
    expect(s.store.sessions()).toEqual([]);
  });
});

describe("only what was said in Rig while it was on", () => {
  const long = (word: string) => `${word} `.repeat(60);

  test("not before the tab was opened, nor after it was closed", async () => {
    const s = setup();
    s.keeper.turnOn();
    s.talk(1, long("earlier"));
    s.t.now += 1000;
    s.finish(1, long("inside"));
    s.talk(1, long("terminal"));
    await s.keeper.look();
    expect(s.asked[0]?.prompt).toContain("inside");
    expect(s.asked[0]?.prompt).not.toMatch(/earlier|terminal/);
    s.talk(1, long("terminal"));
    await s.keeper.look();
    expect(s.asked).toHaveLength(1);
  });

  test("not while it was off or paused, and nothing twice", async () => {
    const s = setup();
    s.keeper.seen([tab(1)]);
    const say = (word: string) => {
      s.t.now += 1000;
      s.talk(1, long(word));
      s.t.now += 1000;
    };
    say("beforeon");
    s.keeper.turnOn();
    say("one");
    s.keeper.pause(true);
    say("whilepaused");
    s.keeper.pause(false);
    say("two");
    s.keeper.turnOff();
    say("whileoff");
    s.keeper.turnOn();
    say("three");
    s.keeper.seen([]);
    await s.keeper.look();
    // Turning it off forgets what came before it.
    expect(s.asked[0]?.prompt).toContain("three");
    expect(s.asked[0]?.prompt).not.toMatch(/beforeon|one one|whilepaused|two|whileoff/);
  });

  test("a pause leaves out only what was said during it", async () => {
    const s = setup();
    s.keeper.turnOn();
    s.keeper.seen([tab(1)]);
    s.talk(1, long("one"));
    s.t.now += 1000;
    s.keeper.pause(true);
    s.t.now += 1000;
    s.talk(1, long("whilepaused"));
    s.t.now += 1000;
    s.keeper.pause(false);
    s.talk(1, long("two"));
    s.keeper.seen([]);
    await s.keeper.look();
    expect(s.asked[0]?.prompt).toMatch(/one one[\s\S]*two two/);
    expect(s.asked[0]?.prompt).not.toContain("whilepaused");
  });

  test("a pause another window made and ended between two looks is left out", async () => {
    const a = setup();
    const b = setup({ home: a.home, config: a.configDir });
    const at = (ms: number) => {
      a.t.now += ms;
      b.t.now = a.t.now;
    };
    a.keeper.turnOn();
    a.keeper.seen([tab(1)]);
    a.talk(1, long("one"));
    at(1000);
    await a.keeper.look();
    at(1000);
    b.keeper.pause(true);
    at(1000);
    a.talk(1, long("whilepaused"));
    at(1000);
    b.keeper.pause(false);
    at(1000);
    await a.keeper.look();
    a.talk(1, long("two"));
    a.keeper.seen([]);
    await a.keeper.look();
    expect(a.asked[0]?.prompt).toMatch(/one one[\s\S]*two two/);
    expect(a.asked[0]?.prompt).not.toContain("whilepaused");
  });

  test("a session that began with a handoff text is read without it", async () => {
    const s = setup();
    s.keeper.turnOn();
    s.keeper.seen([{ ...tab(1), handedOff: true }]);
    s.talk(1, long("carriedover"));
    s.talk(1, long("inside"));
    s.keeper.seen([]);
    await s.keeper.look();
    expect(s.asked[0]?.prompt).toContain("inside");
    expect(s.asked[0]?.prompt).not.toContain("carriedover");
  });

  test("after a crash a session counts up to the last minute noted", async () => {
    const s = setup();
    s.keeper.turnOn();
    s.keeper.seen([tab(1)]);
    s.t.now += 1000;
    s.talk(1, long("inside"));
    s.t.now += 1000;
    await s.keeper.look();
    // No goodbye: another Rig starts, and the session went on in a terminal.
    s.t.now += 1000;
    s.talk(1, long("terminal"));
    const next = setup({ home: s.home, config: s.configDir });
    next.t.now = s.t.now;
    await next.keeper.look();
    expect(next.asked[0]?.prompt).toContain("inside");
    expect(next.asked[0]?.prompt).not.toContain("terminal");
  });
});

describe("two windows", () => {
  /** A call that waits until it is let go, or stopped. */
  const slow = (s: ReturnType<typeof setup>) => {
    let release: (r: Reply) => void = () => {};
    s.replyWith(
      (q) =>
        new Promise((resolve, reject) => {
          release = resolve;
          q.signal.addEventListener("abort", () => reject(new CallFailed("stopped")));
        }),
    );
    return (r: Reply) => release(r);
  };
  const pair = () => {
    const a = setup();
    const b = setup({ home: a.home, config: a.configDir });
    a.keeper.turnOn();
    a.finish(1);
    b.keeper.refresh();
    return { a, b };
  };
  const calling = async (s: ReturnType<typeof setup>) => {
    while (s.asked.length === 0) await Bun.sleep(1);
  };

  test("turned off in one, the other's call is stopped and it stays off", async () => {
    const { a, b } = pair();
    slow(a);
    const looking = a.keeper.look();
    await calling(a);
    b.keeper.turnOff();
    await looking;
    expect(a.asked[0]?.signal.aborted).toBe(true);
    a.keeper.pause(true);
    expect(a.store.settings().on).toBe(false);
    expect(a.store.sessions()).toEqual([]);
  });

  test("an answer that comes after it was turned off elsewhere is dropped", async () => {
    const { a, b } = pair();
    const release = slow(a);
    const looking = a.keeper.look();
    await calling(a);
    b.keeper.turnOff();
    release({ text: answer(1), usd: 0.01 });
    await looking;
    expect(a.store.proposals(a.t.now)).toEqual([]);
  });

  test("turned off elsewhere while the session is read, nothing is sent", async () => {
    const { a, b } = pair();
    a.t.now -= 1000;
    a.talk(1, "x".repeat(300));
    a.t.now += 1000;
    const looking = a.keeper.look();
    b.keeper.turnOff();
    await looking;
    expect(a.asked).toHaveLength(0);
  });

  test("a failed call after it was turned off elsewhere doesn't turn it on again", async () => {
    const { a, b } = pair();
    a.replyWith(async () => {
      b.keeper.turnOff();
      throw new CallFailed("no");
    });
    for (let i = 0; i < 4; i++) {
      await a.keeper.look();
      a.t.now += RETRY_MS;
    }
    expect(a.store.settings()).toEqual({ on: false, paused: false });
    expect(a.store.sessions()).toEqual([]);
  });

  test("quitting stops the call and waits for it", async () => {
    const { a } = pair();
    slow(a);
    const looking = a.keeper.look();
    await calling(a);
    await a.keeper.shutdown();
    expect(a.asked[0]?.signal.aborted).toBe(true);
    await looking;
    expect(existsSync(join(a.store.dir, "lock"))).toBe(false);
    expect(a.store.sessions()).toHaveLength(1); // read next time
  });
});

describe("limits", () => {
  test(`${MAX_PER_DAY} proposals a day for a project, then the next day goes on`, async () => {
    const s = setup();
    s.keeper.turnOn();
    for (let i = 1; i <= 5; i++) s.finish(i);
    for (let i = 0; i < 5; i++) await s.keeper.look();
    expect(s.asked).toHaveLength(MAX_PER_DAY);
    s.t.now += DAY;
    await s.keeper.look();
    expect(s.asked).toHaveLength(MAX_PER_DAY + 1);
  });

  test(`at ${MAX_WAITING} waiting nothing is read until one is decided`, async () => {
    const s = setup();
    s.keeper.turnOn();
    for (let i = 1; i <= 13; i++) s.finish(i);
    for (let day = 0; day < 6; day++) {
      for (let i = 0; i < 4; i++) await s.keeper.look();
      s.t.now += DAY;
    }
    expect(s.keeper.state().waiting).toHaveLength(MAX_WAITING);
    expect(s.asked).toHaveLength(MAX_WAITING);
    s.keeper.reject(s.keeper.state().waiting[0]?.id ?? "");
    await s.keeper.look();
    expect(s.asked).toHaveLength(MAX_WAITING + 1);
  });

  test("the day's money runs out, and each call may only use what is left", async () => {
    const s = setup({ dailyUsd: 0.05 });
    s.keeper.turnOn();
    s.replyWith(async () => ({ text: '{"memories":[]}', usd: 0.02 }));
    for (let i = 1; i <= 4; i++) s.finish(i);
    for (let i = 0; i < 4; i++) await s.keeper.look();
    expect(s.asked.map((q) => Number(q.maxUsd.toFixed(2)))).toEqual([0.05, 0.03]);
    s.t.now += DAY;
    await s.keeper.look();
    expect(s.asked).toHaveLength(3);
  });

  test("a waiting proposal goes after 30 days", async () => {
    const s = setup();
    s.keeper.turnOn();
    s.finish(1);
    await s.keeper.look();
    s.t.now += EXPIRES_MS + 1;
    s.keeper.refresh();
    expect(s.keeper.state().waiting).toEqual([]);
    expect(readdirSync(join(s.store.dir, "proposals"))).toEqual([]);
  });

  test("two windows never read at the same time", async () => {
    const a = setup();
    const b = setup({ home: a.home, config: a.configDir });
    a.keeper.turnOn();
    a.finish(1);
    a.finish(2);
    let release: (r: Reply) => void = () => {};
    a.replyWith(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const looking = a.keeper.look();
    while (a.asked.length === 0) await Bun.sleep(1);
    await b.keeper.look();
    expect(b.asked).toHaveLength(0);
    release({ text: answer(1), usd: 0.01 });
    await looking;
    await b.keeper.look();
    expect(b.asked).toHaveLength(1);
  });

  test("a lock left by a Rig that is gone is taken over", async () => {
    const s = setup();
    s.keeper.turnOn();
    s.finish(1);
    writeFileSync(join(s.store.dir, "lock"), JSON.stringify({ id: "x", pid: 2 ** 30, at: 0 }));
    await s.keeper.look();
    expect(s.asked).toHaveLength(1);
    expect(existsSync(join(s.store.dir, "lock"))).toBe(false);
  });

  test("it looks once a minute, and stops when Rig quits", async () => {
    const s = setup();
    expect(s.pending.map((p) => p.ms)).toEqual([LOOK_MS]);
    s.pending[0]?.run();
    await Bun.sleep(1);
    expect(s.pending).toHaveLength(2);
    await s.keeper.shutdown();
    s.pending[1]?.run();
    await Bun.sleep(1);
    expect(s.pending).toHaveLength(2);
  });
});

describe("failures", () => {
  test("a session is tried twice, and three failures in a row pause it with the reason", async () => {
    const s = setup();
    s.keeper.turnOn();
    for (let i = 1; i <= 3; i++) s.finish(i);
    s.replyWith(async () => {
      throw new CallFailed("not logged in", 0.001);
    });
    await s.keeper.look();
    await s.keeper.look();
    expect(s.asked).toHaveLength(1); // it waits before it tries again
    for (let i = 0; i < 4; i++) {
      s.t.now += RETRY_MS;
      await s.keeper.look();
    }
    expect(s.asked).toHaveLength(3);
    expect(s.keeper.state()).toMatchObject({ on: true, paused: true, problem: "not logged in" });
    expect(s.keeper.state().monthUsd).toBeCloseTo(0.003);
    s.keeper.pause(false);
    expect(s.keeper.state().problem).toBeUndefined();
  });

  test("one session that keeps failing is asked about twice, then left alone", async () => {
    const s = setup();
    s.keeper.turnOn();
    s.finish(1);
    s.replyWith(async () => {
      throw new CallFailed("overloaded", 0.001);
    });
    for (let i = 0; i < 5; i++) {
      await s.keeper.look();
      s.t.now += RETRY_MS;
    }
    expect(s.asked).toHaveLength(2);
    expect(s.store.session(uuid(1))).toBeUndefined();
    expect(s.keeper.state().paused).toBe(false);
  });

  test("a call of unknown cost still counts for something", async () => {
    const s = setup();
    s.keeper.turnOn();
    s.finish(1);
    s.replyWith(async () => {
      throw new Error("lost");
    });
    await s.keeper.look();
    expect(s.keeper.state().monthUsd).toBeGreaterThan(0);
  });

  test.skipIf(process.platform === "win32")("a file it can't delete stops nothing", async () => {
    const s = setup();
    s.keeper.turnOn();
    s.finish(1);
    await s.keeper.look();
    const folder = join(s.store.dir, "proposals");
    chmodSync(folder, 0o500);
    try {
      s.t.now += EXPIRES_MS + 1;
      await s.keeper.look();
      expect(s.keeper.state().waiting).toEqual([]);
      setup({ home: s.home });
    } finally {
      chmodSync(folder, 0o700);
    }
  });

  test("an answer that isn't the JSON asked for proposes nothing", async () => {
    const s = setup();
    s.keeper.turnOn();
    s.finish(1);
    s.replyWith(async () => ({ text: "Sure! Here you go", usd: 0.01 }));
    await s.keeper.look();
    expect(s.keeper.state().waiting).toEqual([]);
    expect(s.keeper.state().monthUsd).toBeCloseTo(0.01);
  });

  test("a project whose auto memory is off is skipped, with a note", async () => {
    const s = setup();
    writeFileSync(join(s.configDir, "settings.json"), '{"autoMemoryEnabled":false}');
    s.keeper.turnOn();
    s.finish(1);
    await s.keeper.look();
    expect(s.asked).toHaveLength(0);
    expect(s.keeper.state().note).toBe("Skipped a session: Claude Code's auto memory is off.");
  });
});

describe("deciding", () => {
  const withOne = async () => {
    const s = setup();
    s.keeper.turnOn();
    s.finish(1);
    await s.keeper.look();
    return { ...s, id: s.keeper.state().waiting[0]?.id ?? "" };
  };

  test("nothing is saved until it is accepted", async () => {
    const s = await withOne();
    expect(existsSync(s.memory)).toBe(false);
    s.keeper.accept(s.id);
    expect(readFileSync(join(s.memory, "amber-rule.md"), "utf8")).toContain("Keep amber.");
    expect(readFileSync(join(s.memory, "MEMORY.md"), "utf8")).toContain("(amber-rule.md)");
    expect(s.keeper.state()).toMatchObject({ waiting: [], undoable: "amber-rule" });
  });

  test("undo takes it out and puts it back in the queue", async () => {
    const s = await withOne();
    s.keeper.accept(s.id);
    s.keeper.undo();
    expect(readdirSync(s.memory)).toEqual([]);
    expect(s.keeper.state().waiting.map((p) => p.id)).toEqual([s.id]);
    expect(s.keeper.state().undoable).toBeUndefined();
  });

  test("a memory that can't be saved stays in the queue, with the reason", async () => {
    const s = await withOne();
    mkdirSync(s.memory);
    writeFileSync(join(s.memory, "amber-rule.md"), "mine");
    expect(() => s.keeper.accept(s.id)).toThrow("already exists");
    expect(s.keeper.state().waiting).toHaveLength(1);
  });

  test("a rejected one keeps no body, is told to Claude and isn't proposed again", async () => {
    const s = await withOne();
    s.keeper.reject(s.id);
    expect(() => s.keeper.accept(s.id)).toThrow("already decided");
    expect(s.store.proposals(s.t.now)[0]).toMatchObject({ status: "rejected", body: "" });
    s.replyWith(async () => ({ text: answer(0), usd: 0.01 }));
    s.finish(2);
    await s.keeper.look();
    expect(s.asked[1]?.prompt).toContain("- amber-rule:");
    expect(s.keeper.state().waiting).toEqual([]);
  });

  test.skipIf(process.platform === "win32")("only the user can open the folder", async () => {
    const s = await withOne();
    expect(statSync(s.store.dir).mode & 0o777).toBe(0o700);
  });
});
