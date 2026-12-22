/**
 * Redacted mode's safety net: the whole app over fixtures that put a
 * fake developer's identity, project, secrets and work on every surface. For each preset and each
 * single switch, no string the active switches promise to hide may reach any captured frame, and
 * harmless words must still show. Off, every sensitive string must show, so the fixtures are known
 * to reach the screen.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitStatus } from "../../../src/git/status.ts";
import type { RunSummary } from "../../../src/persist/run-summaries.ts";
import { writeSessionScore } from "../../../src/persist/score.ts";
import { PRESETS, type RedactState, type Switch } from "../../../src/privacy/redact.ts";
import type { RigEventBody, SessionSummary } from "../../../src/state/events.ts";
import { buildDictionary } from "../../../src/state/redact-dictionary.ts";
import { mountApp, PNG_1X1, SID } from "../../support/ui.tsx";

// ---- the fake developer --------------------------------------------------------------------

const HOME = "/Users/tess";
const ROOT = `${HOME}/clients-wren/acme`;
const UUID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
/** A tab the adapter titled with its own session id. */
const UUID2 = "3f2b8c1d-9e4a-4b7c-8d6e-5a1f0c2b3d4e";
const OUTSIDE = `${HOME}/scratch-ledgerbox/q3-forecast.md`;
const DICTIONARY = buildDictionary({
  home: HOME,
  username: "tess",
  hostname: "tess-mbp.local",
  cwd: ROOT,
  projectRoot: ROOT,
  identity: {
    name: "Tess Okafor",
    email: "tess@okafor.dev",
    remotes: [{ owner: "okafor-labs", repo: "acme" }],
  },
});
/** A project config whose settings carry a path, a project name and a token. */
const TRUST_CONFIG = [
  "[claude]",
  'model = "sk-ant-api03-Zq9xV7mK2pL4wR8tY6uB3nC1"',
  "[local]",
  `models = [{ model = "okafor-labs/Acme-GGUF:Q4_K_M", chat_template = "${OUTSIDE}" }]`,
  "",
].join("\n");
const GIT: GitStatus = { branch: "acme-launch", detached: false, files: 2, added: 9, deleted: 3 };

/**
 * What each switch promises to hide; matched case-insensitively.
 * Long strings also list a distinctive head, so a leak clipped with `…` is still caught.
 */
const HIDDEN: Record<Switch, string[]> = {
  me: [
    "/Users/tess",
    "tess",
    "Okafor",
    "7c9e6679",
    "7425-40de",
    "3f2b8c1d",
    "scratch-ledgerbox",
    "scratch-le",
  ],
  project: ["acme", "okafor-labs", "clients-wren"],
  secrets: [
    "Zq9xV7mK2pL4wR8tY6uB3nC1",
    "Zq9xV7",
    "hunter2-okapi-77",
    "hunter2",
    "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC",
    "MIIEvQ",
    "Wombat-Pass-9",
    "Wombat",
    "rk_live_51HkQ2xVq",
    "51HkQ2",
    "A1b2C3d4E5f6G7h8I9j0",
    "A1b2C3",
    "IOSFODNN7EXAMPLE",
    "IOSFOD",
  ],
  work: [
    "src/billing",
    "invoice.ts",
    "discount.ts",
    "computeOkapiTax",
    "computeOk",
    "listFenceSecret",
    "listFence",
    "quotedFenceCmd",
    "quotedFen",
    "promptFenceVar",
    "promptFen",
    "billing-suite",
    "billing-s",
    "applyDiscountRate",
    "applyDisc",
    "legacyRateTable",
    "taxTableRows",
    "taxTable",
    "db.internal",
    "chargeCustomerNow",
    "chargeCus",
    "refundLedgerEntry",
    "refundLed",
    "ledgerHelpers",
    "ledgerHel",
    "invoices_archive",
    "invoices_",
    "okapi refund flow",
    "okapi ref",
    "Okapi Industries",
    "Okapi Ind",
    "launch-shot",
    "q3-forecast",
    "q3-fore",
    "okapi-hotfix",
    "okapi-hot",
    "legacy-rates",
    "legacy-ra",
    "staging-flags",
    "staging-fl",
    "release-train",
    "force-with-lease",
    "okapi-livebranch",
    "okapi-liv",
    "planFenceRate",
    "planFence",
  ],
};

/** Under `work`: a command's first word and a file's extension stay readable. */
const KEPT_UNDER_WORK: Array<string | RegExp> = ["$ git ", "✓ pnpm ", /█+\.ts\b/, /█+\.png\b/];

/** Shown under every preset: Rig's own labels and plain prose. */
const HARMLESS = [
  "The weather report looked calm today",
  "Here is the launch shot.",
  "risk",
  "changes",
  "notes",
  "observer",
  "Allow once",
];

// ---- the fixture ---------------------------------------------------------------------------

const agent = (messageId: string, text: string): RigEventBody => ({
  type: "message_chunk",
  sessionId: SID,
  role: "agent",
  messageId,
  text,
});
const tool = (
  toolCallId: string,
  fields: Omit<Extract<RigEventBody, { type: "tool_call" }>, "type" | "sessionId" | "toolCallId">,
  sessionId = SID,
): RigEventBody => ({
  type: "tool_call",
  sessionId,
  toolCallId,
  status: "completed",
  ...fields,
});

const PEM = [
  "-----BEGIN PRIVATE KEY-----",
  "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC",
  "-----END PRIVATE KEY-----",
].join("\n");
const ENV = [
  "DATABASE_URL=postgres://admin:Wombat-Pass-9@db.internal:5432/main",
  "STRIPE_SECRET_KEY=rk_live_51HkQ2xVq",
  "GITHUB_TOKEN=ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8",
  "AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE",
].join("\n");

const PROSE = [
  "The weather report looked calm today.",
  "",
  `Session ${UUID} is the one to resume.`,
  "",
  `I read ${ROOT}/src/billing/invoice.ts on tess-mbp.local for Tess Okafor`,
  "(tess@okafor.dev), on the acme-launch branch of https://github.com/okafor-labs/acme/pull/42.",
  "",
  'The key sk-ant-api03-Zq9xV7mK2pL4wR8tY6uB3nC1 and PASSWORD="hunter2-okapi-77" were in the log.',
  "",
  "```ts",
  "export function computeOkapiTax(total: number) {",
  "  return total * 0.15;",
  "}",
  "```",
  "",
  "- ```ts",
  "  const listFenceSecret = 1;",
  "  ```",
  "",
  "> ```sh",
  "> quotedFenceCmd --now",
  "> ```",
  "",
  "Assumption: src/billing/legacy-rates.json is unused.",
].join("\n");

function events(): RigEventBody[] {
  return [
    {
      type: "commands",
      sessionId: SID,
      commands: [{ name: "acme-deploy", description: "Deploy acme to the tess-mbp box" }],
    },
    {
      type: "user_prompt",
      sessionId: SID,
      text: "Check src/billing/invoice.ts:\n```js\nconst promptFenceVar = 2;\n```",
    },
    {
      type: "message_chunk",
      sessionId: SID,
      role: "thought",
      messageId: "th1",
      text: `Thinking about ${ROOT}/src/billing/invoice.ts before tess pushes acme-launch.`,
    },
    {
      type: "recap",
      sessionId: SID,
      recap: "Last time Tess was on acme-launch in src/billing/invoice.ts.",
      loops: [`Finish ${OUTSIDE}`],
    },
    agent("a1", PROSE),
    {
      type: "plan",
      sessionId: SID,
      entries: [
        { content: "Update src/billing/invoice.ts totals", status: "in_progress" },
        { content: "Ship acme-launch for Tess", status: "pending" },
      ],
    },
    tool("b1", {
      toolName: "Bash",
      kind: "execute",
      title: "pnpm vitest run billing-suite --bail",
      rawInput: { command: "pnpm vitest run billing-suite --bail" },
      content: [{ type: "text", text: `${PEM}\n${ENV}` }],
    }),
    tool("r1", {
      toolName: "Read",
      kind: "read",
      title: `Read ${OUTSIDE}`,
      rawInput: { file_path: OUTSIDE },
      content: [{ type: "text", text: "const taxTableRows = loadRates();" }],
    }),
    tool("e1", {
      toolName: "mcp__plugin_example_code__Edit",
      kind: "edit",
      title: "mcp__plugin_example_code__Edit",
      rawInput: {
        edits: [{ file_path: "src/billing/discount.ts", old_string: "0.1", new_string: "0.12" }],
      },
      content: [
        {
          type: "diff",
          path: "src/billing/discount.ts",
          oldText: "export const rate = legacyRateTable;\n",
          newText: "export const rate = applyDiscountRate(0.12);\n",
        },
      ],
    }),
    tool("s1", {
      toolName: "Grep",
      kind: "search",
      title: 'grep -n "chargeCustomerNow" src',
      rawInput: { pattern: "chargeCustomerNow", path: "src" },
    }),
    tool("g1", {
      toolName: "Grep",
      kind: "search",
      title: "grep refundLedgerEntry",
      rawInput: { pattern: "refundLedgerEntry" },
    }),
    tool("g2", {
      toolName: "Glob",
      kind: "search",
      title: "Glob **/ledgerHelpers*",
      rawInput: { pattern: "**/ledgerHelpers*" },
    }),
    tool("q1", {
      toolName: "Bash",
      kind: "execute",
      title: 'sqlite3 app.db "SELECT total FROM invoices_archive"',
      rawInput: { command: 'sqlite3 app.db "SELECT total FROM invoices_archive"' },
    }),
    tool("m1", {
      toolName: "WebSearch",
      kind: "fetch",
      title: 'Search "okapi refund flow"',
      rawInput: { query: "okapi refund flow" },
    }),
    tool("w1", {
      toolName: "Write",
      kind: "edit",
      title: `Write ${OUTSIDE}`,
      rawInput: { file_path: OUTSIDE, content: "forecast" },
    }),
    {
      type: "subagent",
      sessionId: SID,
      childSessionId: "c1",
      title: "audit tess billing",
      agentType: "explore",
      state: "running",
    },
    {
      type: "subagent",
      sessionId: SID,
      childSessionId: "c2",
      title: "review acme for Tess",
      agentType: "review",
      state: "running",
    },
    tool(
      "ct1",
      {
        toolName: "Bash",
        kind: "execute",
        title: "git log --grep=okapi-hotfix",
        status: "in_progress",
        rawInput: { command: "git log --grep=okapi-hotfix" },
      },
      "c1",
    ),
    {
      type: "observer_result",
      sessionId: SID,
      model: "qwen3:4b",
      overview: "Fixing acme billing for Tess.",
      assumptions: [
        { text: `Assumes ${ROOT}/config/staging-flags.toml is current`, cites: [] },
        // Cites a1, so its receipt quotes the sentence holding the key and password.
        { text: "Assumes the key and password in the log get rotated", cites: ["a1"] },
      ],
      summaries: { c2: "audit of acme billing" },
    },
    { type: "notice", sessionId: SID, message: `Saved a copy under ${ROOT}/.rig/acme.json` },
    {
      type: "failure",
      sessionId: SID,
      kind: "turn_failed",
      message: `Couldn't read ${HOME}/scratch-ledgerbox/cache.db`,
      recovery: "retry",
    },
    {
      type: "user_prompt",
      sessionId: SID,
      text: "Here is the launch shot.",
      images: [IMAGE],
    },
    agent(
      "a2",
      "Done.\n\nYour move:\n1. Ask tess-mbp to rebuild acme-launch\n2. Review src/billing/invoice.ts",
    ),
    { type: "turn_end", sessionId: SID, stopReason: "end_turn" },
  ];
}

/** Arrives late, so the risk section's latest row is the destructive command. */
const DESTRUCTIVE = tool("d1", {
  toolName: "Bash",
  kind: "execute",
  title: "rm -rf /Users/tess/scratch-ledgerbox/cache",
  rawInput: { command: "rm -rf /Users/tess/scratch-ledgerbox/cache" },
});

const IMAGE = {
  id: "i1",
  name: "launch-shot.png",
  mimeType: "image/png",
  width: 40,
  height: 30,
};

const QUESTION: RigEventBody = {
  type: "question",
  sessionId: SID,
  toolCallId: "qq1",
  message: "Which acme database?",
  questions: [
    {
      fieldId: "question_0",
      header: "acme DB",
      text: "Which acme database should migrations target?",
      multiSelect: false,
      choices: [
        { value: "s", label: "acme-staging", description: "Tess's staging copy" },
        { value: "p", label: "acme-prod" },
      ],
      customFieldId: "question_0_custom",
    },
  ],
};

const PERMISSION: RigEventBody = {
  type: "permission_request",
  sessionId: SID,
  toolCallId: "pp1",
  title: "git push okafor-labs release-train --force-with-lease",
  toolName: "Bash",
  toolKind: "execute",
  rawInput: { command: "git push okafor-labs release-train --force-with-lease" },
  content: [],
  isPlanApproval: false,
  options: [
    { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
    { optionId: "reject", name: "Deny", kind: "reject_once" },
  ],
};

/** A main-session shell call still running, so the footer's activity line names it. */
const LIVE = "git push okapi-livebranch";
const LIVE_TOOL = tool("lb1", {
  toolName: "Bash",
  kind: "execute",
  title: LIVE,
  status: "in_progress",
  rawInput: { command: LIVE },
});

const PLAN: RigEventBody = {
  type: "permission_request",
  sessionId: SID,
  toolCallId: "pl1",
  title: "Approve Plan",
  toolKind: "switch_mode",
  content: [
    {
      type: "text",
      text: "## Plan\n\nStep one: tidy the rates.\n\n```ts\nconst planFenceRate = 3;\n```",
    },
  ],
  isPlanApproval: true,
  options: [{ optionId: "ok", name: "Yes, go ahead", kind: "allow_once" }],
};

const SESSIONS: SessionSummary[] = [
  { sessionId: "s-old", title: "Fix acme invoice.ts for Tess", updatedAt: "2026-11-01T10:00:00Z" },
  { sessionId: UUID },
];

const RUNS: RunSummary[] = [
  {
    run: {
      v: 1,
      id: "run1",
      cwd: ROOT,
      pid: 1,
      startedAt: 1_000,
      updatedAt: 1_000,
      tabs: [{ sessionId: UUID, earlier: [], lastActiveAt: 1_000 }],
    },
    line: "acme-launch prep for Tess: src/billing/invoice.ts",
    openLoops: 0,
    tabs: [
      {
        tab: { sessionId: UUID, earlier: [], lastActiveAt: 1_000 },
        line: `Read ${OUTSIDE}`,
        openLoops: 0,
        earlier: [],
      },
    ],
  },
];

const NOTES = "# Okapi Industries rollout\n- call Okapi Industries about acme\n  - Tess owns it";

/** The last session's tools in score.json: a home path and a secret-looking command. */
const SAVED_TOOLS = [
  {
    name: "Edit",
    detail: `${HOME}/clients-wren/acme/src/billing/invoice.ts`,
    detailKind: "path" as const,
    command: false,
    state: "done" as const,
  },
  {
    name: "curl -H sk-ant-api03-Zq9xV7mK2pL4wR8tY6uB3nC1 api",
    command: true,
    state: "failed" as const,
  },
];

// ---- the sweep -----------------------------------------------------------------------------

/** At 160 columns: the ticker takes 0-39, the thread 40-101 and the panel 102-159. */
const OPEN = { panelWidth: 58, tickerWidth: 40, collapsed: [] };
/** A frame without its spinners, to tell when scrolling has stopped moving anything. */
const still = (frame: string) => frame.replace(/[⠀-⣿]/g, " ");

function at(frame: string, text: string): { x: number; y: number } | undefined {
  const lines = frame.split("\n");
  const y = lines.findIndex((l) => l.includes(text));
  return y < 0 ? undefined : { x: (lines[y] as string).indexOf(text) + 1, y };
}

/** Every frame worth checking under one state: the app, scrolled through, then each window. */
async function sweep(state: RedactState): Promise<Record<string, string>> {
  // The ticker's idle state lists the last session's saved tools (no tools run in this app).
  const scorePath = join(mkdtempSync(join(tmpdir(), "rig-leak-")), "score.json");
  writeSessionScore(scorePath, "previous", { tools: 2, added: 0, removed: 0 }, SAVED_TOOLS, 1);
  const idle = await mountApp({
    width: 160,
    height: 30,
    project: "acme",
    layout: OPEN,
    score: { path: scorePath },
    redact: { initial: state, dictionary: DICTIONARY },
  });
  const idleFrame = await idle.frameWhere((f) => f.includes("last session"));
  if (!idleFrame.includes("last session")) throw new Error("tickerIdle: no saved tools");
  idle.setup.renderer.destroy();
  // The untrusted project config's window shows the file's own lines.
  const trust = await mountApp({
    width: 160,
    height: 30,
    project: "acme",
    layout: OPEN,
    projectConfig: { path: `${ROOT}/.rig/config.toml`, text: TRUST_CONFIG, trusted: false },
    redact: { initial: state, dictionary: DICTIONARY },
  });
  const trustFrame = await trust.frameWhere((f) => f.includes("claude.model ="));
  if (!trustFrame.includes("claude.model =")) throw new Error("trustConfig: no settings");
  trust.setup.renderer.destroy();
  // The start screen of an empty thread: a loop and a recap with a path and a name.
  const start = await mountApp({
    width: 160,
    height: 30,
    project: "acme",
    git: GIT,
    layout: OPEN,
    loops: [`Finish ${ROOT}/src/billing/invoice.ts for Tess Okafor`],
    runs: RUNS,
    redact: { initial: state, dictionary: DICTIONARY },
  });
  const startFrame = await start.frameWhere((f) => f.includes("recent runs") && f.includes("ago"));
  if (!startFrame.includes("next up") || !startFrame.includes("ago")) {
    throw new Error("start: no loops or runs");
  }
  start.setup.renderer.destroy();
  const app = await mountApp({
    width: 160,
    height: 50,
    project: "acme",
    git: GIT,
    layout: OPEN,
    notes: { text: NOTES },
    sessions: SESSIONS,
    runs: RUNS,
    images: { i1: { ...IMAGE, data: PNG_1X1 } },
    events: events(),
    redact: { initial: state, dictionary: DICTIONARY },
  });
  // An untitled tab takes the real fallback; the sessions list falls back to the id's head.
  app.addTab("t2", UUID);
  app.addTab("t3", UUID2, [{ type: "session_info", sessionId: UUID2, title: UUID2.slice(0, 8) }]);
  app.tabs.select("t1");
  const { setup } = app;
  const frames: Record<string, string> = {
    tickerIdle: idleFrame,
    trustConfig: trustFrame,
    start: startFrame,
  };
  /** Renders until `marker` shows, and fails the sweep if it never does. */
  const capture = async (name: string, marker: string, absent = false) => {
    const f = await app.frameWhere((frame) => frame.includes(marker) !== absent);
    if (f.includes(marker) === absent) throw new Error(`${name}: "${marker}" never changed`);
    frames[name] = f;
    return f;
  };
  // The tray's second step; the tools are still folded into their group row.
  await capture("main", "Review ");
  if (!frames.main?.includes(" steps ")) throw new Error("main: no folded group row");
  // Ctrl+E is the input's end-of-line key; the expanded view toggles from the panel.
  setup.mockInput.pressKey("p", { ctrl: true });
  setup.mockInput.pressKey("e", { ctrl: true });
  // Unfolded, the tools' group row is gone.
  await capture("expanded", " steps ", true);

  // Windows over the expanded app.
  setup.mockInput.pressKey("n", { ctrl: true });
  await capture("sessions", "Fix ");
  app.pressEsc();
  await setup.mockInput.typeText("/resume");
  setup.mockInput.pressEnter();
  await capture("earlier", "prep for");
  app.pressEsc();
  await setup.mockInput.typeText("/redact");
  setup.mockInput.pressEnter();
  await capture("picker", "Strict");
  app.pressEsc();
  await setup.mockInput.typeText("/ac");
  await capture("popup", "-deploy");
  for (let i = 0; i < 3; i++) setup.mockInput.pressBackspace();
  await app.frame();
  setup.mockInput.pressKey("o", { ctrl: true });
  await capture("peek", "2 of 2");
  setup.mockInput.pressArrow("up");
  await capture("peekShell", "1 of 2");
  app.pressEsc();
  const chip = at(await app.frame(), "▣ ");
  if (!chip) throw new Error("the image chip is not on screen");
  await setup.mockMouse.click(chip.x - 1, chip.y);
  await capture("preview", "preview ·");
  app.pressEsc();

  // The thread scrolled to its top, then the panel to its end, a frame every few wheel steps.
  const scrollThrough = async (name: string, x: number, direction: "up" | "down") => {
    let f = await app.frame();
    for (let i = 0; i < 60; i++) {
      for (let s = 0; s < 3; s++) await setup.mockMouse.scroll(x, 25, direction);
      const next = await app.frame();
      if (still(next) === still(f)) break;
      frames[`${name}${i}`] = next;
      f = next;
    }
  };
  await scrollThrough("thread", 70, "up");
  const threads = Object.keys(frames).filter((k) => k.startsWith("thread"));
  if (threads.length < 2) throw new Error(`thread: only ${threads.length} scrolled frames`);
  // The first prompt's fence opener, in the thread column.
  const top = frames[threads[threads.length - 1] as string] ?? "";
  if (!top.split("\n").some((l) => [...l].slice(40, 102).join("").includes("```js"))) {
    throw new Error("thread: the first prompt was never reached");
  }
  await scrollThrough("panel", 130, "down");
  // The ticker: scrolled both ways. If the wheel moved nothing, its whole list must already show,
  // newest (Write) to oldest (pnpm), so a broken scroll step can't hide rows.
  const before = Object.keys(frames).length;
  await scrollThrough("tickerDown", 20, "down");
  await scrollThrough("tickerUp", 20, "up");
  if (Object.keys(frames).length === before) {
    const ticker = (await app.frame())
      .split("\n")
      .map((l) => [...l].slice(0, 40).join(""))
      .join("\n");
    if (!ticker.includes("✓ Write") || !ticker.includes("✓ pnpm")) {
      throw new Error("ticker: the wheel moved nothing and the list does not fit");
    }
  }

  // A new turn running a shell call (the footer's activity line), then a plan to approve; the
  // turn ends before the rest.
  app.log.append({ type: "user_prompt", sessionId: SID, text: "Run the live check." });
  app.log.append(LIVE_TOOL);
  await capture("live", "running git");
  app.log.append(PLAN);
  await capture("plan", "approve to start");
  app.log.append({ type: "permission_outcome", sessionId: SID, toolCallId: "pl1", optionId: "ok" });
  app.log.append({ ...LIVE_TOOL, status: "completed" } as RigEventBody);
  app.log.append({ type: "turn_end", sessionId: SID, stopReason: "end_turn" });
  await capture("liveDone", "running git", true);

  // A destructive command, the question, then the permission once it is answered; the panel
  // scrolled back up shows the risk row's latest command and the waiting row.
  app.log.append(DESTRUCTIVE);
  app.log.append(QUESTION);
  await capture("question", "question ·");
  app.log.append({ type: "question_answer", sessionId: SID, toolCallId: "qq1", action: "decline" });
  app.log.append(PERMISSION);
  await capture("permission", "permission ·");
  await scrollThrough("waiting", 130, "up");
  setup.renderer.destroy();
  return frames;
}

const lower = (s: string) => s.toLowerCase();

/** Column ranges of the ticker, thread and panel at 160 columns. */
const REGIONS: Array<[number, number]> = [
  [0, 40],
  [40, 102],
  [102, 160],
];
const CHROME = /[│╭╮╰╯─]/g;

/**
 * Each column region's rows joined into one string, borders, scrollbars and padding dropped, so a
 * string wrapped across rows still matches: once joined with nothing (a path broken mid-token) and
 * once with a space (prose wrapped at a word).
 */
function collapsed(frame: string): string[] {
  const rows = frame.split("\n").map((l) => [...l]);
  const out: string[] = [];
  for (const [a, b] of REGIONS) {
    const cells = rows.map((r) => {
      const cut = r.slice(a, b);
      if (cut.length === b - a && /[█▀▄]/.test(cut[cut.length - 1] ?? "")) cut.pop();
      return cut.join("").replace(CHROME, " ").replace(/\s+/g, " ").trim();
    });
    out.push(cells.join(""), cells.join(" "));
  }
  return out;
}

/** Runs of text between borders, scrollbars and padding: the interiors of whatever boxes a row crosses. */
const SEGMENT_BREAK = /[│╭╮╰╯─█▀▄]|\s{2,}/;

/**
 * A string wrapped inside any box, wherever it sits (a window centred across the column regions
 * included): one row has a run ending with its head and the next row a run starting with its tail.
 */
function wrapsAcrossRows(frame: string, hidden: string): boolean {
  const runs = lower(frame)
    .split("\n")
    .map((row) =>
      row
        .split(SEGMENT_BREAK)
        .map((s) => s.trim())
        .filter((s) => s !== ""),
    );
  const h = lower(hidden);
  for (let y = 0; y + 1 < runs.length; y++) {
    const ends = runs[y] ?? [];
    const starts = runs[y + 1] ?? [];
    for (let k = 2; k <= h.length - 2; k++) {
      const head = h.slice(0, k).trim();
      const tail = h.slice(k).trim();
      if (head.length < 2 || tail.length < 2) continue;
      if (ends.some((r) => r.endsWith(head)) && starts.some((r) => r.startsWith(tail))) {
        return true;
      }
    }
  }
  return false;
}

function leaks(frames: Record<string, string>, hidden: string[]): string[] {
  const found: string[] = [];
  for (const [name, frame] of Object.entries(frames)) {
    const joined = collapsed(frame).map(lower);
    for (const h of hidden) {
      if (lower(frame).includes(lower(h))) {
        const line = frame.split("\n").find((l) => lower(l).includes(lower(h)));
        found.push(`${name}: "${h}" in: ${line?.trim()}`);
      } else if (joined.some((j) => j.includes(lower(h))) || wrapsAcrossRows(frame, h)) {
        found.push(`${name}: "${h}" wrapped across rows`);
      }
    }
  }
  return found;
}

/** Off: the surfaces whose strings also show elsewhere, each checked in its own frame. */
function offPerFrame(frames: Record<string, string>): string[] {
  const has = (name: string, text: string) => frames[name]?.includes(text) === true;
  const any = (prefix: string, text: string) =>
    Object.entries(frames).some(([k, f]) => k.startsWith(prefix) && f.includes(text));
  const checks: Array<[string, boolean]> = [
    ["permission has its work-only argument", has("permission", "release-train")],
    ["live has the running command", has("live", `running ${LIVE}`)],
    ["plan has its fenced code", has("plan", "planFenceRate")],
    ["peekShell has the subagent's shell argument", has("peekShell", "okapi-hotfix")],
    ["preview has the image name", has("preview", "preview · 1 of 1 · launch-shot.png")],
    [
      "header has the id-titled tab",
      (frames.main ?? "").split("\n")[0]?.includes("3f2b8c1d") === true,
    ],
    ["sessions falls back to the id's head", has("sessions", "7c9e6679")],
    ["question has its project-named option", has("question", "acme-staging")],
    ["tickerIdle has the saved path and command", has("tickerIdle", "Zq9xV7")],
    ["trustConfig has the config's path", has("trustConfig", "scratch-ledgerbox")],
    ["trustConfig has the config's project name", has("trustConfig", "okafor-labs")],
    ["trustConfig has the config's token", has("trustConfig", "Zq9xV7mK2pL4wR8tY6uB3nC1")],
    ["notes show the client heading", any("panel", "Okapi Industries rollout")],
  ];
  return checks.filter(([, ok]) => !ok).map(([what]) => what);
}

const only = (...switches: Switch[]): RedactState => ({ on: true, switches });
const CASES: Array<[string, RedactState]> = [
  ["Default", { on: true, switches: [...PRESETS.default] }],
  ["Strict", { on: true, switches: [...PRESETS.strict] }],
  ["me", only("me")],
  ["project", only("project")],
  ["secrets", only("secrets")],
  ["work", only("work")],
];

describe("the leak matcher", () => {
  const row = (ticker: string, thread: string, panel: string) =>
    `${ticker.padEnd(40)}${`│ ${thread}`.padEnd(61)}█${`│ ${panel}`.padEnd(58)}`;
  test("catches a path wrapped mid-token and prose wrapped at a word, past borders", () => {
    const frame = [
      row("", "│ see ~/scratch-led", "call Okapi"),
      row("", "│ gerbox/x.md now", "Industries today"),
    ].join("\n");
    expect(leaks({ f: frame }, ["scratch-ledgerbox", "Okapi Industries"])).toEqual([
      'f: "scratch-ledgerbox" wrapped across rows',
      'f: "Okapi Industries" wrapped across rows',
    ]);
    expect(leaks({ f: frame }, ["tess", "acme"])).toEqual([]);
  });

  test("catches a string wrapped inside a window that crosses the column regions", () => {
    // A window from column 60 to 130: its first row's text runs past column 102.
    const win = (text: string) =>
      `${"".padEnd(40)}│${"".padEnd(19)}│ ${text.padEnd(67)}│${"".padEnd(29)}`;
    const frame = [
      win(`${"x".repeat(28)} notes for scratch-ledg`),
      win("erbox/x.md and Okapi"),
      win("Industries"),
    ].join("\n");
    // The bands alone miss both: the head and tail land in different regions.
    expect(collapsed(frame).some((j) => j.includes("scratch-ledgerbox"))).toBe(false);
    expect(leaks({ f: frame }, ["scratch-ledgerbox", "Okapi Industries", "tess"])).toEqual([
      'f: "scratch-ledgerbox" wrapped across rows',
      'f: "Okapi Industries" wrapped across rows',
    ]);
  });
});

describe("redacted mode leak test", () => {
  test("off: every sensitive string reaches some frame", async () => {
    const frames = await sweep({ on: false, switches: [...PRESETS.strict] });
    if (process.env.LEAK_DUMP) {
      await Bun.write(
        `${process.env.LEAK_DUMP}/off.txt`,
        Object.entries(frames)
          .map(([k, v]) => `==== ${k}\n${v}`)
          .join("\n"),
      );
    }
    const all = Object.values(frames).join("\n");
    const missing = Object.values(HIDDEN)
      .flat()
      .filter((h) => !all.includes(h));
    expect(missing).toEqual([]);
    expect(offPerFrame(frames)).toEqual([]);
  }, 30_000);

  for (const [name, state] of CASES) {
    test(`${name}: nothing promised hidden reaches a frame; harmless words stay`, async () => {
      const frames = await sweep(state);
      if (process.env.LEAK_DUMP) {
        await Bun.write(
          `${process.env.LEAK_DUMP}/${name}.txt`,
          Object.entries(frames)
            .map(([k, v]) => `==== ${k}\n${v}`)
            .join("\n"),
        );
      }
      const hidden = state.switches.flatMap((s) => HIDDEN[s]);
      expect(leaks(frames, hidden)).toEqual([]);
      const all = Object.values(frames).join("\n");
      expect(HARMLESS.filter((w) => !all.includes(w))).toEqual([]);
      if (state.switches.includes("work")) {
        const gone = KEPT_UNDER_WORK.filter((k) =>
          typeof k === "string" ? !all.includes(k) : !k.test(all),
        );
        expect(gone).toEqual([]);
      }
    }, 30_000);
  }
});
