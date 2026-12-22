#!/usr/bin/env bun
/**
 * `bun run demo`: the real Rig on a scripted agent, so you can see and change the interface without
 * a Claude account, a model download or any cost. Each prompt you send plays the next scene. It runs
 * in a temporary project with a temporary RIG_HOME, both removed when you quit.
 */
import "@opentui/solid/preload";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Step, Turn } from "../test/support/fake-agent.ts";

const { boot } = await import("../src/app/boot.tsx");
const { contextTurn, FakeAgent } = await import("../test/support/fake-agent.ts");
const { fakeRunner } = await import("../test/support/fake-runner.ts");
const { isHandoffPrompt } = await import("../src/state/handoff.ts");
const { housekeepingStore } = await import("../src/persist/housekeeping.ts");
const { loadFixture } = await import("../test/support/fixtures.ts");

const temp = realpathSync(mkdtempSync(join(tmpdir(), "rig-demo-")));
// However it ends, bar a kill -9.
process.on("exit", () => rmSync(temp, { recursive: true, force: true }));
const project = join(temp, "teapot-shop");
const home = join(temp, "rig-home");
mkdirSync(project);
mkdirSync(home);

/** One prompt's scene, built from these. `turn` keeps its tool and message ids apart. */
function stage(sessionId: string, turn: number) {
  const id = (name: string) => `${name}-${turn}`;
  const wait = (ms: number): Step => ({ kind: "wait", ms });
  const update = (data: Record<string, unknown>, session = sessionId): Step => ({
    kind: "update",
    data: { sessionId: session, update: data },
  });
  /** A message arriving a few words at a time. */
  const say = (text: string, name = "reply"): Step[] =>
    (text.match(/(?:\S+\s*){1,4}/g) ?? []).flatMap((part) => [
      update({
        sessionUpdate: "agent_message_chunk",
        messageId: id(name),
        content: { type: "text", text: part },
      }),
      wait(60),
    ]);
  const plan = (done: number, ...entries: string[]): Step =>
    update({
      sessionUpdate: "plan",
      entries: entries.map((content, i) => ({
        content,
        priority: "medium",
        status: i < done ? "completed" : i === done ? "in_progress" : "pending",
      })),
    });
  const call = (name: string, toolName: string, title: string, rawInput: unknown, on = sessionId) =>
    update(
      {
        sessionUpdate: "tool_call",
        toolCallId: id(name),
        title,
        name: toolName,
        kind: toolName === "Bash" ? "execute" : toolName === "Edit" ? "edit" : "read",
        status: "in_progress",
        rawInput,
        content: [],
        _meta: { claudeCode: { toolName } },
      },
      on,
    );
  const result = (name: string, content: unknown[], on = sessionId) =>
    update(
      { sessionUpdate: "tool_call_update", toolCallId: id(name), status: "completed", content },
      on,
    );
  const output = (text: string) => [{ type: "content", content: { type: "text", text } }];
  return { id, wait, update, say, plan, call, result, output, sessionId };
}
type Stage = ReturnType<typeof stage>;

const PRICE = "src/price.ts";
const TASKS = [
  "design: Read the price code",
  "quality: Fix the rounding",
  "testing: Run the tests",
];

/** A task list, a subagent, an edit and a test run. */
const work = (s: Stage): Step[] => {
  const child = s.id("child");
  const helper = (state: string) =>
    s.update({
      sessionUpdate: "subagent_update",
      sessionId: child,
      title: "Find every price calculation",
      description: "Explore",
      state: { state },
    });
  return [
    s.plan(0, ...TASKS),
    ...s.say("I'll look at how prices are rounded first.", "intro"),
    helper("running"),
    s.call("grep", "Bash", "grep -rn toFixed src", { command: "grep -rn toFixed src" }, child),
    s.wait(1500),
    s.result("grep", s.output("src/price.ts:4:  return Number(total.toFixed(1));"), child),
    helper("completed"),
    s.plan(1, ...TASKS),
    s.call("edit", "Edit", `Edit ${PRICE}`, { file_path: PRICE }),
    s.wait(800),
    s.result("edit", [
      {
        type: "diff",
        path: PRICE,
        oldText: "  return Number(total.toFixed(1));\n",
        newText: "  return Math.round(total * 100) / 100;\n",
      },
    ]),
    s.plan(2, ...TASKS),
    s.call("test", "Bash", "bun test", { command: "bun test" }),
    // Long enough to edit, cancel or send now a message sent meanwhile.
    s.wait(5000),
    s.result("test", s.output("12 pass\n0 fail")),
    s.plan(3, ...TASKS),
    ...s.say(
      "Prices now round to the cent. I assumed they are never negative.\n\nAll 12 tests pass.",
    ),
  ];
};

/** A command the risk rules flag, waiting for permission. */
const permission = (s: Stage): Step[] => {
  const command = "rm -rf dist && bun run build";
  return [
    ...s.say("The old build has to go before I make a new one.", "intro"),
    s.call("build", "Bash", command, { command }),
    {
      kind: "permission",
      data: {
        sessionId: s.sessionId,
        toolCall: {
          toolCallId: s.id("build"),
          kind: "execute",
          status: "pending",
          title: command,
          name: "Bash",
          content: [],
          rawInput: { command },
          _meta: { claudeCode: { toolName: "Bash" } },
        },
        options: [
          { optionId: "allow-once", name: "Yes", kind: "allow_once" },
          { optionId: "reject-once", name: "No", kind: "reject_once" },
        ],
      },
    },
    s.wait(600),
    s.result("build", s.output("Built dist/ in 0.4 s")),
    ...s.say("Done. In the demo nothing runs, whichever answer you give."),
  ];
};

/** A question, then a list of things for the user to do. */
const question = (s: Stage): Step[] => {
  const message = "Which currency should new shops start with?";
  return [
    s.call("ask", "AskUserQuestion", message, {}),
    {
      kind: "elicitation",
      data: {
        sessionId: s.sessionId,
        toolCallId: s.id("ask"),
        mode: "form",
        message,
        requestedSchema: {
          type: "object",
          properties: {
            question_0: {
              title: "Currency",
              type: "string",
              oneOf: [
                { const: "Euro", title: "Euro", description: "Two decimals." },
                { const: "Yen", title: "Yen", description: "No decimals." },
              ],
            },
            question_0_custom: { title: "Other", type: "string" },
          },
        },
      },
    },
    s.result("ask", s.output("Answered.")),
    ...s.say("Thanks, that's set.\n\nYour move:\n1. Open the shop page\n2. Check one price"),
  ];
};

const SCENES = [work, permission, question];
const recorded = loadFixture("normal-turn");
const answer = (kind: string) => recorded.find((r) => r.kind === kind)?.data as object;

const HOUR_MS = 3_600_000;
/** A reset time worded the way `/usage` words it. */
const resets = (inHours: number) =>
  new Date(Date.now() + inHours * HOUR_MS)
    .toLocaleString("en-US", {
      timeZone: "UTC",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    })
    .replace(/,\s/, " at ")
    .replace(/\s/g, " ")
    .concat(" GMT+0");
const usageReply = () =>
  [
    "## Usage",
    "### Limits",
    `**5-hour limit** — **24%** · Resets ${resets(3)}`,
    `**Weekly · all models** — **41%** · Resets ${resets(80)}`,
  ].join("\n");

let sessions = 0;
/** A fresh scripted agent for each tab. */
function demoAgent() {
  const sessionId = `demo-${++sessions}`;
  let folded = 0;
  const turns = Array.from({ length: 60 }, (_, turn): Turn => {
    const s = stage(sessionId, turn);
    const scene = SCENES[turn % SCENES.length] ?? work;
    const used = s.update({
      sessionUpdate: "usage_update",
      used: 40_000 + turn * 9_000,
      size: 1_000_000,
    });
    return { steps: [used, ...scene(s)] };
  });
  return new FakeAgent({
    newSession: { response: { ...answer("new"), sessionId } },
    turns,
    // Send a message while a scene plays: it is read at the next step, and gets a reaction. Until
    // then it can be edited, cancelled or sent now, which cuts the step short.
    folds: true,
    onFold: (session, text) =>
      stage(session, ++folded).say(
        `Reaction: ${text.includes("?") ? "👀" : text.includes("!") ? "🎉" : "👍"}`,
        "nod",
      ),
    // Rig's own prompts: a starter prompt for a fresh session, the limits, the context breakdown.
    answer: (session, text) => {
      if (isHandoffPrompt(text)) {
        return {
          steps: stage(session, 0).say("Continue the teapot shop: add a sale price.", "draft"),
        };
      }
      if (text === "/usage") {
        const update = {
          sessionUpdate: "agent_message_chunk",
          messageId: "usage",
          content: { type: "text", text: usageReply() },
        };
        return { steps: [{ kind: "update", data: { sessionId: session, update } }] };
      }
      return text === "/context" ? contextTurn(session) : undefined;
    },
  });
}

/** Two proposals for `/housekeeping` to show; an accepted one goes to the temporary folder. */
const kept = housekeepingStore(home);
kept.saveSettings({ on: true, paused: false });
const suggest = (hoursAgo: number, name: string, description: string, body: string) =>
  kept.saveProposal({
    id: name,
    name,
    type: "project",
    description,
    body,
    status: "waiting",
    at: Date.now() - hoursAgo * HOUR_MS,
    project,
    dir: join(temp, "claude", "projects", "teapot-shop", "memory"),
  });
suggest(
  26,
  "round-totals-once",
  "Totals are rounded once, at the end",
  "Round a total once, after every item is added. Rounding each item first made totals a cent off. This applies to anything that adds up prices.",
);
suggest(
  3,
  "ask-before-new-packages",
  "Ask before adding a package",
  "Ask before adding a package, and say what it replaces. The shop has to load on old phones, so its size is kept small.",
);

/** A newer Rig turns up after a while; `/update` plays its download. Nothing is fetched. */
const demoUpdater: NonNullable<Parameters<typeof boot>[0]["updater"]> = ({ onChange }) => {
  const version = "9.9.0";
  const ready = {
    progress: { phase: "ready", version },
    offer: { version, ready: true },
  } as const;
  let status: Parameters<typeof onChange>[0] = { progress: { phase: "idle" } };
  const set = (next: typeof status) => {
    status = next;
    onChange(next);
  };
  const timers = [setTimeout(() => set(ready), 8_000)];
  const total = 38_400_000;
  return {
    status: () => status,
    update() {
      set({ progress: { phase: "checking" } });
      for (let i = 0; i <= 8; i++) {
        const received = (total / 8) * i;
        const progress = { phase: "downloading", version, received, total } as const;
        timers.push(setTimeout(() => set({ progress }), 1_200 + i * 400));
      }
      timers.push(setTimeout(() => set(ready), 5_000));
    },
    // As if another window were open, since the demo can't restart itself.
    others: () => 1,
    stop: () => timers.forEach(clearTimeout),
  };
};

await boot({
  updater: demoUpdater,
  launch: (connect) => demoAgent().launch(connect),
  askHousekeeping: async () => ({ text: '{"memories": []}', usd: 0 }),
  // The side session that answers `/usage` and `/context`.
  launchUsage: () => (connect) => demoAgent().launch(connect),
  launchLocal: () => (connect) => demoAgent().launch(connect),
  cwd: project,
  // Nothing of the user's own Claude Code setup is read.
  env: {
    ...process.env,
    RIG_HOME: home,
    CLAUDE_CONFIG_DIR: join(temp, "claude"),
    CLAUDE_CODE_EXECUTABLE: undefined,
    // The debug log goes to the real ~/.rig, whatever RIG_HOME says.
    RIG_DEBUG: undefined,
  },
  runner: fakeRunner(),
});
