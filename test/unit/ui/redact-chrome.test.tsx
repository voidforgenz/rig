import { describe, expect, test } from "bun:test";
import type { GitStatus } from "../../../src/git/status.ts";
import { PRESETS, type RedactState, type Switch } from "../../../src/privacy/redact.ts";
import type { RigEventBody } from "../../../src/state/events.ts";
import { mountApp, PNG_1X1, permission, SID } from "../../support/ui.tsx";

const OPEN = { panelWidth: 58, tickerWidth: 40, collapsed: [] };
const STRICT: RedactState = { on: true, switches: [...PRESETS.strict] };
const only = (...switches: Switch[]): RedactState => ({ on: true, switches });
const OFF: RedactState = { on: false, switches: [...PRESETS.strict] };

const git: GitStatus = {
  branch: "zebra-stripes",
  detached: false,
  files: 0,
  added: 0,
  deleted: 0,
};
const prompt = (text: string): RigEventBody => ({ type: "user_prompt", sessionId: SID, text });
const bash = (id: string, title: string, command: string): RigEventBody => ({
  type: "tool_call",
  sessionId: SID,
  toolCallId: id,
  toolName: "Bash",
  kind: "execute",
  title,
  status: "completed",
  rawInput: { command },
});

/** The last tool call has to have happened before a frame can show it, so settle once. */
async function frameOf(opts: Parameters<typeof mountApp>[0], need?: (f: string) => boolean) {
  const app = await mountApp(opts);
  const f = need ? await app.frameWhere(need) : await app.frame();
  app.setup.renderer.destroy();
  return f;
}

describe("redacted mode in the header", () => {
  test("project and branch are barred under project; off shows them", async () => {
    const off = await frameOf({ git, width: 160, redact: { initial: OFF } });
    expect(off.split("\n")[0]).toContain("acme-api");
    expect(off.split("\n")[0]).toContain("⎇ zebra-stripes");

    const strict = await frameOf({ git, width: 160, redact: { initial: STRICT } });
    const head = strict.split("\n")[0] ?? "";
    expect(head).toContain("⎇ █████████████");
    expect(head).not.toContain("zebra");
    expect(head).not.toContain("acme");

    const me = await frameOf({ git, width: 160, redact: { initial: only("me") } });
    expect(me.split("\n")[0]).toContain("⎇ zebra-stripes");
    const project = await frameOf({ git, width: 160, redact: { initial: only("project") } });
    expect(project.split("\n")[0]).toContain("⎇ █████████████");
  });

  test("a tab titled by its session id is barred under me", async () => {
    const run = async (state: RedactState) => {
      const app = await mountApp({ width: 160, redact: { initial: state } });
      app.addTab("t2", "okapi42x", [
        { type: "session_info", sessionId: "okapi42x", title: "okapi42x" },
      ]);
      const f = await app.frame();
      app.setup.renderer.destroy();
      return f.split("\n")[0] ?? "";
    };
    expect(await run(OFF)).toContain("okapi42x");
    const masked = await run(only("me"));
    expect(masked).not.toContain("okapi42x");
    expect(masked).toContain("████████");
  });
});

describe("redacted mode in the HUD and todo strip", () => {
  const plan: RigEventBody = {
    type: "plan",
    sessionId: SID,
    entries: [{ content: "Review the acme-launch plan", status: "in_progress" }],
  } as RigEventBody;

  test("the current task never shows in the strip and is masked on the compact line", async () => {
    const off = await frameOf({ events: [plan], redact: { initial: OFF } });
    expect(off).not.toContain("acme-launch");
    const compactOff = await frameOf({ events: [plan], height: 30, redact: { initial: OFF } });
    expect(compactOff).toContain("acme-launch");
    const compact = await frameOf({ events: [plan], height: 30, redact: { initial: STRICT } });
    expect(compact).not.toContain("acme-launch");
  });
});

describe("redacted mode in the activity line", () => {
  const running = (fields: Partial<Extract<RigEventBody, { type: "tool_call" }>>) =>
    ({
      type: "tool_call",
      sessionId: SID,
      toolCallId: "live1",
      status: "in_progress",
      ...fields,
    }) as RigEventBody;
  const shell = running({
    toolName: "Bash",
    kind: "execute",
    title: "git push zebra-hotfix",
    rawInput: { command: "git push zebra-hotfix" },
  });
  const grep = running({
    toolName: "Grep",
    kind: "search",
    title: "grep zebraLedger",
    rawInput: { pattern: "zebraLedger" },
  });
  const has = (text: string) => (f: string) => f.includes(text);

  test("a running shell command keeps its first word under work; off shows it whole", async () => {
    const events = [prompt("go"), shell];
    const off = await frameOf({ width: 160, events, redact: { initial: OFF } }, has("running "));
    expect(off).toContain("running git push zebra-hotfix");
    const work = await frameOf(
      { width: 160, events, redact: { initial: only("work") } },
      has("running "),
    );
    expect(work).toContain("running git ████ ████████████");
    expect(work).not.toContain("zebra-hotfix");
  });

  test("a running search keeps its first word under work", async () => {
    const events = [prompt("go"), grep];
    const work = await frameOf(
      { width: 160, events, redact: { initial: only("work") } },
      has("running "),
    );
    expect(work).toContain("running grep ███████████");
    expect(work).not.toContain("zebraLedger");
  });
});

describe("redacted mode in the mode picker", () => {
  // 45 letters, a space, then the project name: the 50-cell clip cuts it to `acm…`.
  const description = `${"q".repeat(45)} acme deploys`;
  const options: RigEventBody = {
    type: "config_options",
    sessionId: SID,
    configOptions: [
      {
        id: "mode",
        name: "Mode",
        currentValue: "default",
        options: [{ value: "default", name: "Manual", description }],
      },
    ],
  } as RigEventBody;
  const picker = async (state: RedactState) => {
    const app = await mountApp({ width: 160, events: [options], redact: { initial: state } });
    await app.setup.mockInput.typeText("/mode");
    app.setup.mockInput.pressEnter();
    const f = await app.frameWhere((frame) => frame.includes("qqq"));
    app.setup.renderer.destroy();
    return f;
  };

  test("a description is masked before it is clipped", async () => {
    expect(await picker(OFF)).toContain(" acm…");
    const on = await picker(only("project"));
    expect(on).not.toContain(" acm");
    expect(on).toContain(" ███…");
  });
});

describe("redacted mode in the panel", () => {
  const notes =
    "# Where things stand\n- ship acme-launch\n  - nested tess item\n> quoted words\nplain";

  test("notes are barred per line under work, keeping the count readable", async () => {
    const text = `${notes}\n- a\n- b\n- c\n- d`;
    const ready = (f: string) => f.includes("more lines") && f.includes("ship");
    const readyBars = (f: string) => f.includes("more lines") && f.includes("█████");
    const off = await frameOf(
      { layout: OPEN, height: 70, notes: { text }, redact: { initial: OFF } },
      ready,
    );
    expect(off).toContain("ship acme-launch");
    const work = await frameOf(
      { layout: OPEN, height: 70, notes: { text }, redact: { initial: only("work") } },
      readyBars,
    );
    expect(work).not.toContain("ship");
    expect(work).not.toContain("nested");
    expect(work).not.toContain("quoted");
    expect(work).toContain("█████");
    expect(work).toMatch(/\+\d+ more lines/);
    // Without work the notes stay prose; only names are masked.
    const me = await frameOf(
      { layout: OPEN, height: 70, notes: { text }, redact: { initial: only("me") } },
      ready,
    );
    expect(me).toContain("nested ████ item");
    expect(me).toContain("ship acme-launch");
  });

  test("a rulebook row masks its command (first word kept), a path subject and the project", async () => {
    const events = [
      prompt("clean up"),
      bash("t1", "Delete", "rm -rf /tmp/zebra-build"),
      {
        type: "tool_call",
        sessionId: SID,
        toolCallId: "e1",
        toolName: "Edit",
        kind: "edit",
        title: "Edit package.json",
        status: "completed",
        rawInput: { file_path: "package.json", old_string: "a", new_string: "b" },
      } as RigEventBody,
    ];
    const off = await frameOf({ layout: OPEN, height: 60, events, redact: { initial: OFF } });
    expect(off).toContain("Writes outside acme-api/");
    expect(off).toMatch(/Changes dependencies +1 .*\n.*│ +package\.json/);
    const work = await frameOf({ layout: OPEN, height: 60, events, redact: { initial: STRICT } });
    expect(work).not.toContain("package.json");
    expect(work).toMatch(/Changes dependencies +1 .*\n.*│ +███████\.json/);
    expect(work).toContain("Writes outside ████-api/");

    const destructive = [prompt("clean up"), bash("t1", "Delete", "rm -rf /tmp/zebra-build")];
    const cmd = await frameOf({
      layout: OPEN,
      height: 60,
      events: destructive,
      redact: { initial: only("work") },
    });
    expect(cmd).not.toContain("zebra-build");
    expect(cmd).toMatch(/Deletes files +1 .*\n.*│ +rm █+ █+/);
  });

  test("a subagent's last shell tool title keeps its first word under work", async () => {
    const events: RigEventBody[] = [
      {
        type: "subagent",
        sessionId: SID,
        childSessionId: "c1",
        title: "check tess settings",
        agentType: "explore",
        state: "running",
      } as RigEventBody,
      {
        type: "tool_call",
        sessionId: "c1",
        toolCallId: "ct1",
        title: "git log --oneline",
        toolName: "Bash",
        kind: "execute",
        status: "in_progress",
        rawInput: { command: "git log --oneline" },
      } as RigEventBody,
    ];
    const off = await frameOf({ layout: OPEN, height: 70, events, redact: { initial: OFF } });
    expect(off).toContain("git log --oneline");
    const on = await frameOf({
      layout: OPEN,
      height: 70,
      events,
      redact: { initial: only("work") },
    });
    expect(on).not.toContain("oneline");
    expect(on).toMatch(/git █+ █+/);
  });
});

describe("redacted mode in the ticker", () => {
  const events = [prompt("go"), bash("t1", "git status --short", "git status --short")];

  test("a Bash row keeps its first word and bars the rest under work", async () => {
    const off = await frameOf({ width: 160, height: 40, events, redact: { initial: OFF } });
    expect(off).toContain("✓ git status --short");
    const on = await frameOf({
      width: 160,
      height: 40,
      events,
      redact: { initial: only("work") },
    });
    expect(on).toContain("✓ git ██████ ███████");
    expect(on).not.toContain("--short");
  });

  test("an MCP search row never draws its query", async () => {
    const search: RigEventBody = {
      type: "tool_call",
      sessionId: SID,
      toolCallId: "s1",
      toolName: "mcp__plugin_example_code__Search",
      title: "mcp__plugin_example_code__Search",
      status: "completed",
      rawInput: { content_regex: "launchSecret", file_glob_patterns: ["src/**/*.ts"] },
    } as RigEventBody;
    const on = await frameOf({
      width: 160,
      height: 40,
      events: [prompt("go"), search],
      redact: { initial: only("work") },
    });
    expect(on).not.toContain("launchSecret");
    expect(on).toContain("Search");
  });
});

describe("redacted mode in the dock", () => {
  test("a shell permission keeps its first word under work; off shows it whole", async () => {
    const off = await frameOf({ events: [permission()], redact: { initial: OFF } });
    expect(off).toContain("$ pnpm prisma migrate dev");
    const on = await frameOf({ events: [permission()], redact: { initial: only("work") } });
    expect(on).toContain("$ pnpm ██████ ███████ ███");
    expect(on).not.toContain("prisma");
    // The panel's waiting row and the ticker's tray line mask it too.
    expect(on).toContain("1 claude · pnpm ██████");
    expect(on).toContain("Allow once");
    expect(on).toContain("permission · Bash");
  });

  test("the permission's tool name and a question header are masked", async () => {
    const events: RigEventBody[] = [
      {
        type: "permission_request",
        sessionId: SID,
        toolCallId: "r1",
        title: "Read tess-notes",
        toolName: "Read",
        toolKind: "read",
        content: [],
        isPlanApproval: false,
        options: [{ optionId: "yes", name: "Allow tess", kind: "allow_once" }],
      },
    ];
    const on = await frameOf({ events, redact: { initial: only("me") } });
    expect(on).toContain("Read ████-notes");
    expect(on).toContain("Allow ████");
    expect(on).not.toContain("tess");
  });
});

describe("redacted mode in attachment chips", () => {
  test("a sent image chip keeps only its extension under work", async () => {
    const ref = { id: "s1", name: "launch-shot.png", mimeType: "image/png", width: 40, height: 30 };
    const opts = {
      events: [{ type: "user_prompt" as const, sessionId: SID, text: "look", images: [ref] }],
      images: { s1: { ...ref, data: PNG_1X1 } },
    };
    const off = await frameOf({ ...opts, redact: { initial: OFF } });
    expect(off).toContain("▣ launch-shot.png · 40×30");
    const on = await frameOf({ ...opts, redact: { initial: only("work") } });
    expect(on).toContain("▣ ███████████.png · 40×30");
    expect(on).not.toContain("launch-shot");
  });
});

describe("redacted mode in the windows", () => {
  const sessions = [
    { sessionId: "old-1", title: "Fix tess login bug", updatedAt: "2026-11-01T10:00:00Z" },
    { sessionId: "zq81f3k9-aaaa", title: undefined },
  ];
  const open = async (state: RedactState) => {
    const app = await mountApp({ sessions, redact: { initial: state } });
    app.setup.mockInput.pressKey("n", { ctrl: true });
    const f = await app.frameWhere((frame) => frame.includes("New session"));
    app.setup.renderer.destroy();
    return f;
  };

  test("session labels are masked, and the id fallback is barred under me", async () => {
    const off = await open(OFF);
    expect(off).toContain("Fix tess login bug");
    expect(off).toContain("zq81f3k9");
    const on = await open(only("me"));
    expect(on).toContain("Fix ████ login bug");
    expect(on).not.toContain("zq81f3k9");
    expect(on).toContain("New session");
  });
});

const sub = (title: string): RigEventBody[] => [
  {
    type: "subagent",
    sessionId: SID,
    childSessionId: "c1",
    title,
    agentType: "explore",
    state: "running",
  } as RigEventBody,
];

describe("redacted mode, review fixes", () => {
  test("the image preview band masks the file name", async () => {
    const ref = { id: "s1", name: "launch-shot.png", mimeType: "image/png", width: 40, height: 30 };
    const app = await mountApp({
      events: [{ type: "user_prompt", sessionId: SID, text: "look", images: [ref] }],
      images: { s1: { ...ref, data: PNG_1X1 } },
      redact: { initial: only("work") },
    });
    const lines = (await app.frame()).split("\n");
    const y = lines.findIndex((l) => l.includes("▣ "));
    await app.setup.mockMouse.click((lines[y] as string).indexOf("▣"), y);
    const f = await app.frameWhere((frame) => frame.includes("preview ·"));
    app.setup.renderer.destroy();
    expect(f).toContain("preview · 1 of 1 · ███████████.png · 40×30");
    expect(f).not.toContain("launch-shot");
  });

  test("the command popup masks an agent command and measures the masked name", async () => {
    const commands: RigEventBody = {
      type: "commands",
      sessionId: SID,
      commands: [{ name: "acme-deploy", description: "Deploy acme to prod" }],
    } as RigEventBody;
    const run = async (state: RedactState) => {
      const app = await mountApp({ events: [commands], redact: { initial: state } });
      await app.setup.mockInput.typeText("/acme");
      const f = await app.frame();
      app.setup.renderer.destroy();
      return f;
    };
    expect(await run(OFF)).toContain("/acme-deploy");
    const on = await run(only("project"));
    expect(on).toContain("/████-deploy");
    expect(on).toContain("Deploy ████ to prod");
    expect(on).toContain("COMMANDS");
    expect(on).not.toContain("acme-deploy");
  });

  test("the observer band masks before it clips, and the overview is masked", async () => {
    const { observerBand } = await import("../../../src/ui/panel/sections/observer.tsx");
    const { initialObserver } = await import("../../../src/state/observer.ts");
    const show = (t: string) => t.replaceAll("acmecorp", "████████");
    const band = observerBand(
      initialObserver("s1"),
      0,
      { phase: "stopped", reason: "acmecorp-run failed" },
      undefined,
      14,
      show,
    );
    expect(band).toBe("stopped: ████…");
    expect(band).not.toContain("acme");

    const app = await mountApp({
      layout: OPEN,
      height: 70,
      width: 200,
      runner: { phase: "stopped", reason: "acme exploded" },
      events: [
        {
          type: "observer_result",
          sessionId: SID,
          model: "qwen3:4b",
          overview: "Fixing the acme redirect.",
          assumptions: [],
          summaries: {},
        } as RigEventBody,
      ],
      redact: { initial: only("project") },
    });
    const f = await app.frame();
    app.setup.renderer.destroy();
    expect(f).toContain("Fixing the ████ redirect.");
    expect(f).toContain("stopped: ████ exploded");
  });

  test("changes rows, the max-edits path and boot details are masked", async () => {
    const events: RigEventBody[] = [
      prompt("go"),
      {
        type: "tool_call",
        sessionId: SID,
        toolCallId: "e1",
        toolName: "Edit",
        kind: "edit",
        title: "Edit src/acme-widget.ts",
        status: "completed",
        content: [{ type: "diff", path: "src/acme-widget.ts", oldText: "a\n", newText: "b\n" }],
        rawInput: { file_path: "src/acme-widget.ts" },
      } as RigEventBody,
    ];
    const opts = { layout: OPEN, height: 70, events };
    // HEALTH is all clear, so it folds on its own: open it for its rows.
    const withHealth = async (o: Parameters<typeof mountApp>[0]) => {
      const app = await mountApp(o);
      const f = await app.openSections("health");
      app.setup.renderer.destroy();
      return f;
    };
    const off = await withHealth({ ...opts, redact: { initial: OFF } });
    expect(off).toContain("acme-widget.ts");
    expect(off).toMatch(/max edits\s+1 · src\/acme-widget\.ts/);
    const on = await withHealth({ ...opts, redact: { initial: only("project") } });
    expect(on).not.toContain("acme-widget");
    expect(on).toMatch(/max edits\s+1 · [^\n]*████-widget/);
    expect(on).toMatch(/████-widget\.ts/);

    const boot = await withHealth({ layout: OPEN, height: 70, redact: { initial: only("work") } });
    expect(boot).toContain("██████.toml clean");
  });

  test("peek masks the agent title", async () => {
    const run = async (state: RedactState) => {
      const app = await mountApp({
        events: sub("check tess settings"),
        redact: { initial: state },
      });
      app.setup.mockInput.pressKey("o", { ctrl: true });
      const f = await app.frame();
      app.setup.renderer.destroy();
      return f;
    };
    expect(await run(OFF)).toContain("peek · explore · check tess settings");
    const on = await run(only("me"));
    expect(on).toContain("peek · explore · check ████ settings");
    expect(on).not.toContain("tess settings");
  });

  test("a question header, a permission tool name and plan options are masked", async () => {
    const question: RigEventBody = {
      type: "question",
      sessionId: SID,
      toolCallId: "q1",
      message: "Which?",
      questions: [
        {
          fieldId: "question_0",
          header: "tess DB",
          text: "Which?",
          multiSelect: false,
          choices: [{ value: "a", label: "a" }],
          customFieldId: "question_0_custom",
        },
      ],
    };
    const q = await frameOf({ events: [question], redact: { initial: only("me") } });
    expect(q).toContain("question · ████ DB");

    const tool: RigEventBody = {
      type: "permission_request",
      sessionId: SID,
      toolCallId: "r1",
      title: "Do it",
      toolName: "tess_tool",
      toolKind: "other",
      content: [],
      isPlanApproval: false,
      options: [{ optionId: "yes", name: "Allow once", kind: "allow_once" }],
    };
    const t = await frameOf({ events: [tool], redact: { initial: only("me") } });
    expect(t).toContain("permission · ████_tool");

    const plan: RigEventBody = {
      type: "permission_request",
      sessionId: SID,
      toolCallId: "p1",
      title: "Approve Plan",
      toolKind: "switch_mode",
      content: [{ type: "text", text: "## Plan\n\nStep one." }],
      isPlanApproval: true,
      options: [{ optionId: "ok", name: "Yes, tell tess", kind: "allow_once" }],
    };
    const p = await frameOf({ events: [plan], redact: { initial: only("me") } }, (f) =>
      f.includes("[1]"),
    );
    expect(p).toContain("[1] Yes, tell ████");
    expect(p).not.toContain("tell tess");
  });

  test("an execute-kind tool that is not Bash gets the $ prompt and command masking", async () => {
    const shell: RigEventBody = {
      type: "permission_request",
      sessionId: SID,
      toolCallId: "r1",
      title: "make deploy-acme",
      toolName: "Shell",
      toolKind: "execute",
      content: [],
      isPlanApproval: false,
      options: [{ optionId: "yes", name: "Allow once", kind: "allow_once" }],
    };
    expect(await frameOf({ events: [shell], redact: { initial: OFF } })).toContain(
      "$ make deploy-acme",
    );
    const on = await frameOf({ events: [shell], redact: { initial: only("work") } });
    expect(on).toContain("$ make ███████████");
    expect(on).not.toContain("deploy-acme");
  });

  test("a subagent's retitled shell call never shows its first title; off is unchanged", async () => {
    const child = (title: string, extra: Record<string, unknown> = {}): RigEventBody =>
      ({
        type: "tool_call",
        sessionId: "c1",
        toolCallId: "ct1",
        title,
        status: "in_progress",
        ...extra,
      }) as RigEventBody;
    const retitled: RigEventBody[] = [
      ...sub("worker"),
      child("git push origin secret-branch", { toolName: "Bash", kind: "execute" }),
      {
        type: "tool_call_update",
        sessionId: "c1",
        toolCallId: "ct1",
        title: "Bash",
      } as RigEventBody,
    ];
    const opts = { layout: OPEN, height: 70 };
    const on = await frameOf({ ...opts, events: retitled, redact: { initial: only("work") } });
    expect(on).not.toContain("secret-branch");

    const raw: RigEventBody[] = [
      ...sub("worker"),
      child("mcp__srv__Ping", { toolName: "mcp__srv__Ping" }),
    ];
    const off = await frameOf({ ...opts, events: raw, redact: { initial: OFF } });
    expect(off).toContain("mcp__srv__Ping");
  });
});

describe("redacted mode in ListBody", () => {
  test("detail and note are masked", async () => {
    const { testRender } = await import("@opentui/solid");
    const { createSignal } = await import("solid-js");
    const { ListBody } = await import("../../../src/ui/windows/list.tsx");
    const { RedactProvider } = await import("../../../src/ui/redact-context.ts");
    const { ThemeContext } = await import("../../../src/ui/theme/theme-context.ts");
    const { createTheme } = await import("../../../src/ui/theme/theme.ts");
    const { buildDictionary } = await import("../../../src/state/redact-dictionary.ts");
    const dict = buildDictionary({
      home: "/Users/tess",
      username: "tess",
      hostname: "h",
      cwd: "/Users/tess/code/acme",
      projectRoot: "/Users/tess/code/acme",
      identity: { remotes: [] },
    });
    const draw = async (state: RedactState) => {
      const [s] = createSignal(state);
      const [d] = createSignal(dict);
      const setup = await testRender(
        () => (
          <ThemeContext.Provider value={createTheme("dark", "truecolor")}>
            <RedactProvider state={s} dictionary={d}>
              <ListBody
                rows={[{ label: "row", detail: "owned by tess" }]}
                cursor={0}
                note="ask tess"
              />
            </RedactProvider>
          </ThemeContext.Provider>
        ),
        { width: 60, height: 8 },
      );
      await setup.renderOnce();
      const f = setup.captureCharFrame();
      setup.renderer.destroy();
      return f;
    };
    const off = await draw(OFF);
    expect(off).toContain("owned by tess");
    expect(off).toContain("ask tess");
    const on = await draw(only("me"));
    expect(on).toContain("owned by ████");
    expect(on).toContain("ask ████");
  });
});
