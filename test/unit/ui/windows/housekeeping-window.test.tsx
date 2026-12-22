import { expect, test } from "bun:test";
import { createSignal } from "solid-js";
import type { HousekeepingState, Proposal } from "../../../../src/persist/housekeeping.ts";
import type { Housekeeping } from "../../../../src/ui/actions.ts";
import { SEEN_MS } from "../../../../src/ui/windows/housekeeping.tsx";
import { mountApp } from "../../../support/ui.tsx";

const proposal = (name: string, more: Partial<Proposal> = {}): Proposal => ({
  v: 1,
  id: name,
  name,
  type: "project",
  description: `About ${name}`,
  body: `Everything on ${name}.`,
  status: "waiting",
  at: 1_000,
  project: "/Users/tess/code/acme",
  dir: "/memory",
  ...more,
});

/** Housekeeping with the state a test gives it, and what was asked of it. */
function fake(initial: Partial<HousekeepingState>) {
  const [state, setState] = createSignal<HousekeepingState>({
    on: true,
    paused: false,
    waiting: [],
    monthUsd: 0.41,
    full: false,
    ...initial,
  });
  const calls: string[] = [];
  const drop = (id: string) =>
    setState((s) => ({ ...s, waiting: s.waiting.filter((p) => p.id !== id) }));
  const housekeeping: Housekeeping = {
    state,
    refresh: () => void calls.push("refresh"),
    turnOn: () => {
      calls.push("on");
      setState((s) => ({ ...s, on: true }));
    },
    turnOff: () => {
      calls.push("off");
      setState((s) => ({ ...s, on: false }));
    },
    pause: (paused) => {
      calls.push(paused ? "pause" : "resume");
      setState((s) => ({ ...s, paused }));
    },
    accept: (id) => {
      calls.push(`accept ${id}`);
      if (id === "taken") throw new Error("a memory named taken already exists");
      drop(id);
      setState((s) => ({ ...s, undoable: id }));
    },
    reject: (id) => {
      calls.push(`reject ${id}`);
      drop(id);
    },
    undo: () => void calls.push("undo"),
  };
  return { housekeeping, calls, setState };
}

async function open(
  initial: Partial<HousekeepingState>,
  more: Parameters<typeof mountApp>[0] = {},
) {
  const { housekeeping, calls, setState } = fake(initial);
  const app = await mountApp({ width: 130, height: 50, housekeeping, ...more });
  await app.setup.mockInput.typeText("/housekeeping");
  app.setup.mockInput.pressEnter();
  await Bun.sleep(5);
  /** Presses a key once what is on screen has been there long enough to count as seen. */
  const press = async (key: string) => {
    await Bun.sleep(SEEN_MS + 10);
    await app.setup.mockInput.typeText(key);
    await app.frame();
    return app.frame();
  };
  await app.frame();
  return { app, press, setState, asked: calls, frame: app.frame };
}

const flat = (frame: string) => frame.replace(/[│\s]+/g, " ");

test("off, it says what is sent and where before anything can start; only y turns it on", async () => {
  const { app, press, asked } = await open({ on: false });
  const f = flat(await app.frame());
  expect(f).toContain("housekeeping · off");
  expect(f).toContain("Claude Haiku");
  expect(f).toContain("uses your plan, or your API key");
  expect(f).toContain("until you accept it");
  await press("a");
  await press("o");
  app.setup.mockInput.pressEnter();
  expect(asked).toEqual(["refresh"]);
  expect(await press("y")).toContain("Nothing to review");
  expect(asked).toEqual(["refresh", "on"]);
});

test("esc leaves it off", async () => {
  const { app, asked } = await open({ on: false });
  app.pressEsc();
  expect(await app.frame()).not.toContain("housekeeping · off");
  expect(asked).toEqual(["refresh"]);
});

test("proposals are decided one at a time", async () => {
  const { app, press, asked } = await open({ waiting: [proposal("prices"), proposal("dates")] });
  const f = await app.frame();
  expect(f).toContain("2 to review · about $0.41 this month");
  expect(f).toContain("About prices");
  expect(f).toContain("Everything on prices.");
  expect(f).toContain("project · acme · prices.md");
  expect(f).not.toContain("About dates");
  expect(await press("a")).toContain("About dates");
  const done = await press("r");
  expect(done).toContain("Nothing to review");
  expect(done).toContain("Saved prices.md. Press u to take it back.");
  expect(done).toContain("u undo accept");
  await press("u");
  expect(asked).toEqual(["refresh", "accept prices", "reject dates", "undo"]);
});

test("the memory on screen stays when another arrives before it, and a double press decides one", async () => {
  const { app, press, setState, asked } = await open({ waiting: [proposal("prices")] });
  setState((s) => ({ ...s, waiting: [proposal("newer"), ...s.waiting] }));
  expect(await app.frame()).toContain("About prices");
  await press("a");
  await app.setup.mockInput.typeText("a");
  expect(await app.frame()).toContain("About newer");
  expect(asked).toEqual(["refresh", "accept prices"]);
});

test("a memory that takes the place of one decided elsewhere has to be seen first", async () => {
  const { app, press, setState, asked } = await open({ waiting: [proposal("prices")] });
  await Bun.sleep(SEEN_MS + 10);
  setState((s) => ({ ...s, waiting: [proposal("dates")] }));
  await app.setup.mockInput.typeText("a");
  expect(await app.frame()).toContain("About dates");
  expect(asked).toEqual(["refresh"]);
  await press("a");
  expect(asked).toEqual(["refresh", "accept dates"]);
});

test("a memory that couldn't be saved says why, and stays", async () => {
  const { press } = await open({ waiting: [proposal("taken")] });
  const f = await press("a");
  expect(flat(f)).toContain("That didn't work: a memory named taken already exists.");
  expect(f).toContain("About taken");
});

test("a long memory says there is more to read, and scrolls", async () => {
  const body = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
  const { app } = await open({ waiting: [proposal("long", { body })] }, { height: 40 });
  const f = await app.frame();
  expect(f).toContain("scroll to read all of it");
  expect(f).not.toContain("line 29");
  for (let i = 0; i < 30; i++) app.setup.mockInput.pressArrow("down");
  expect(await app.frame()).toContain("line 29");
});

test("paused by failures, it gives the reason; p resumes, o turns it off", async () => {
  const { app, press, asked } = await open({ paused: true, problem: "not logged in" });
  expect(await app.frame()).toContain("It stopped: not logged in");
  await press("p");
  expect(await press("o")).toContain("housekeeping · off");
  expect(asked).toEqual(["refresh", "resume", "off"]);
});

test("redacted mode masks a proposal like any other text", async () => {
  const waiting = [proposal("tess-prices", { body: "tess likes round prices" })];
  const { app } = await open(
    { waiting },
    { redact: { initial: { on: true, switches: ["me", "project"] } }, project: "shop" },
  );
  const f = await app.frame();
  expect(f).toContain("likes round prices");
  expect(f).not.toContain("tess");
  expect(f).not.toContain("acme");
});

test("the start screen says how many wait, and nothing when none do or it is off", async () => {
  const some = await mountApp({
    width: 130,
    height: 50,
    housekeeping: fake({ waiting: [proposal("prices")] }).housekeeping,
  });
  expect(await some.frame()).toContain("1 memory to review   /housekeeping");
  for (const quiet of [{}, { on: false, waiting: [proposal("prices")] }]) {
    const { housekeeping } = fake(quiet);
    const none = await mountApp({ width: 130, height: 50, housekeeping });
    expect(await none.frame()).not.toContain("to review");
  }
});

test("without Claude Code the command only says so", async () => {
  const app = await mountApp({ width: 130, height: 50 });
  await app.setup.mockInput.typeText("/housekeeping");
  app.setup.mockInput.pressEnter();
  await Bun.sleep(5);
  expect(app.calls.notices).toEqual(["Housekeeping needs Claude Code, and Rig has none here."]);
});
