import { describe, expect, test } from "bun:test";
import { SyntaxStyle } from "@opentui/core";
import { testRender, useRenderer } from "@opentui/solid";
import { createTwoFilesPatch } from "diff";
import { createSignal } from "solid-js";
import {
  compilePolicy,
  PRESETS,
  type RedactState,
  redactPatch,
} from "../../../../src/privacy/redact.ts";
import { buildDictionary } from "../../../../src/state/redact-dictionary.ts";
import { initialTranscript, type TranscriptItem } from "../../../../src/state/transcript.ts";
import { RedactProvider } from "../../../../src/ui/redact-context.ts";
import { createTheme } from "../../../../src/ui/theme/theme.ts";
import { ThemeContext } from "../../../../src/ui/theme/theme-context.ts";
import { TranscriptItems } from "../../../../src/ui/transcript/transcript.tsx";
import { mountApp, SID } from "../../../support/ui.tsx";

const DICT = buildDictionary({
  home: "/Users/tess",
  username: "tess",
  hostname: "tess-mbp.local",
  cwd: "/Users/tess/code/acme",
  projectRoot: "/Users/tess/code/acme",
  identity: { remotes: [] },
  branch: "acme-launch",
});
const OFF: RedactState = { on: false, switches: [...PRESETS.strict] };
const STRICT: RedactState = { on: true, switches: [...PRESETS.strict] };
const SECRETS: RedactState = { on: true, switches: ["secrets"] };

function transcriptOf(items: TranscriptItem[]) {
  return {
    ...initialTranscript("s"),
    items,
    index: Object.fromEntries(items.map((it, i) => [it.key, i])),
  };
}

/** Markdown lays out asynchronously: render until the frame stops changing. */
async function settle(setup: { renderOnce(): Promise<void>; captureCharFrame(): string }) {
  let last = "";
  for (let same = 0, i = 0; same < 6 && i < 60; i++) {
    await setup.renderOnce();
    await Bun.sleep(20);
    const frame = setup.captureCharFrame();
    same = frame === last ? same + 1 : 0;
    last = frame;
  }
  return last;
}

/** The thread alone, expanded, under `state`; with no state, outside any provider (today). */
async function draw(items: TranscriptItem[], state?: RedactState): Promise<string> {
  const [s] = createSignal(state ?? OFF);
  const [d] = createSignal(DICT);
  const thread = () => (
    <TranscriptItems
      transcript={transcriptOf(items)}
      syntax={SyntaxStyle.fromStyles({}, useRenderer().nativeScene)}
      streaming={false}
      expanded
      tick={0}
      now={0}
      openRows={new Set()}
    />
  );
  const setup = await testRender(
    () => (
      <ThemeContext.Provider value={createTheme("dark", "truecolor")}>
        {state ? (
          <RedactProvider state={s} dictionary={d}>
            {thread()}
          </RedactProvider>
        ) : (
          thread()
        )}
      </ThemeContext.Provider>
    ),
    { width: 100, height: 40 },
  );
  const frame = await settle(setup);
  setup.renderer.destroy();
  return frame;
}

/** Off is byte-identical to the thread with no redacted mode at all. */
async function offMatchesToday(items: TranscriptItem[]) {
  const today = await draw(items);
  expect(await draw(items, OFF)).toBe(today);
  return today;
}

const you = (text: string): TranscriptItem => ({ kind: "user", key: "u1", text });
const claude = (text: string): TranscriptItem => ({ kind: "agent", key: "a1", text });
const tool = (extra: Partial<Extract<TranscriptItem, { kind: "tool" }>>): TranscriptItem => ({
  kind: "tool",
  key: "tool:t1",
  toolCallId: "t1",
  title: "Tool",
  status: "completed",
  content: [],
  ...extra,
});

const FENCED = "Try this:\n\n```ts\nconst launchRate = 42;\n```\n\nThen rerun.";

describe("redacted mode in the thread", () => {
  test("fenced code in Claude's prose is barred per line under work", async () => {
    const today = await offMatchesToday([claude(FENCED)]);
    expect(today).toContain("const launchRate = 42;");
    const f = await draw([claude(FENCED)], STRICT);
    expect(f).not.toContain("launchRate");
    expect(f).toContain("█".repeat(22));
    expect(f).toContain("Try this:");
    expect(f).toContain("Then rerun.");
  });

  test("fenced code in your prompt is barred, fences kept", async () => {
    const today = await offMatchesToday([you(FENCED)]);
    expect(today).toContain("const launchRate = 42;");
    const f = await draw([you(FENCED)], STRICT);
    expect(f).not.toContain("launchRate");
    expect(f).toContain("```ts");
    expect(f).toContain("█".repeat(22));
    expect(f).toContain("Try this:");
  });

  test("a shell command keeps its first word", async () => {
    const bash = tool({
      title: "git push origin acme-launch",
      toolName: "Bash",
      toolKind: "execute",
    });
    const today = await offMatchesToday([bash]);
    expect(today).toContain("git push origin acme-launch");
    expect(await draw([bash], STRICT)).toContain("git ████ ██████ ███████████");
  });

  test("an execute-kind title is a command even without the Bash name", async () => {
    const run = tool({ title: "make deploy", toolKind: "execute" });
    expect(await draw([run], STRICT)).toContain("make ██████");
  });

  test("a diff's lines are barred, line numbers kept", async () => {
    const edit = tool({
      title: "Edit",
      content: [
        {
          type: "diff",
          path: "/Users/tess/code/acme/src/auth.ts",
          oldText: "const alpha = 1;\n",
          newText: "const betaValue = 2;\n",
        },
      ],
    });
    const today = await offMatchesToday([edit]);
    expect(today).toContain("const betaValue = 2;");
    const f = await draw([edit], STRICT);
    expect(f).not.toContain("betaValue");
    expect(f).not.toContain("alpha");
    expect(f).toContain("████████████████████");
    expect(f).toMatch(/1\s.*█/);
  });

  test("the patch handed to the diff is built from the real text, header keeps its extension", () => {
    const path = "/Users/tess/code/acme/src/auth.ts";
    const real = createTwoFilesPatch(path, path, "a\n", "b\n");
    const masked = redactPatch(real, compilePolicy(STRICT, DICT));
    expect(masked).toContain("--- ~/████/████/███/████.ts");
    expect(masked).toContain("@@ -1,1 +1,1 @@");
  });

  test("a private-key block in tool output is barred under secrets alone", async () => {
    const pem =
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEabcdef\nQRST==\n-----END RSA PRIVATE KEY-----";
    const read = tool({ title: "Read key", content: [{ type: "text", text: pem }] });
    expect(await offMatchesToday([read])).toContain("MIIEabcdef");
    const f = await draw([read], SECRETS);
    expect(f).not.toContain("MIIEabcdef");
    expect(f).not.toContain("QRST");
    expect(f).toContain("██████████");
  });

  test("tool output text is barred per line under work", async () => {
    const out = tool({
      title: "Read notes",
      content: [{ type: "text", text: "first line here\n  - indented item" }],
    });
    expect(await offMatchesToday([out])).toContain("first line here");
    const f = await draw([out], STRICT);
    expect(f).toContain("█".repeat(15));
    expect(f).toContain(`  - ${"█".repeat(13)}`);
  });

  test("a Grep title keeps its first word and bars the pattern under work", async () => {
    const grep = tool({ title: 'grep -n "getToken" src', toolName: "Grep", toolKind: "search" });
    expect(await offMatchesToday([grep])).toContain('grep -n "getToken" src');
    expect(await draw([grep], STRICT)).toContain("grep ██ ██████████ ███");
    expect(await draw([grep], { on: true, switches: ["me"] })).toContain('"getToken"');
  });

  test("fetch-kind titles (WebSearch, WebFetch) bar their query", async () => {
    const web = tool({ title: 'Search "launch plan"', toolName: "WebSearch", toolKind: "fetch" });
    expect(await offMatchesToday([web])).toContain('Search "launch plan"');
    expect(await draw([web], STRICT)).toContain("Search ███████ █████");
    const find = tool({ title: "Find `src/**/*.ts`", toolKind: "search" });
    expect(await draw([find], STRICT)).toContain("Find █████████████");
  });

  test("a waiting shell permission's title keeps its first word", async () => {
    const permission: TranscriptItem = {
      kind: "permission",
      key: "permission:p1",
      toolCallId: "p1",
      title: "rm -rf acme-dist",
      toolName: "Bash",
      isPlanApproval: false,
      options: [],
      content: [],
    };
    expect(await offMatchesToday([permission])).toContain("rm -rf acme-dist");
    expect(await draw([permission], STRICT)).toContain("rm ███ █████████");
  });

  test("a running shell tool waiting on you shows the command masked", async () => {
    const items: TranscriptItem[] = [
      tool({
        title: "git push origin acme-launch",
        toolName: "Bash",
        toolKind: "execute",
        status: "pending",
      }),
      {
        kind: "permission",
        key: "permission:t1",
        toolCallId: "t1",
        title: "git push origin acme-launch",
        toolName: "Bash",
        isPlanApproval: false,
        options: [],
        content: [],
      },
    ];
    expect(await offMatchesToday(items)).toContain("git push origin acme-launch");
    expect(await draw(items, STRICT)).toContain("git ████ ██████ ███████████");
  });

  test("a question's message goes through the hook", async () => {
    const q: TranscriptItem = {
      kind: "question",
      key: "question:q",
      toolCallId: "q",
      message: "Ship to tess?",
      questions: [],
      answer: "accept",
    };
    expect(await offMatchesToday([q])).toContain("Ship to tess?");
    expect(await draw([q], STRICT)).toContain("Ship to ████?");
  });
});

describe("redacted mode in the app thread", () => {
  const toolCall = (id: string, title: string, extra: object = {}) => ({
    type: "tool_call" as const,
    sessionId: SID,
    toolCallId: id,
    title,
    status: "completed" as const,
    ...extra,
  });

  test("a folded group's labels mask shell names as commands", async () => {
    const events = [
      { type: "user_prompt" as const, sessionId: SID, text: "go" },
      toolCall("a", "git push origin acme-launch", { toolName: "Bash", kind: "execute" }),
      toolCall("b", "Read notes", {}),
      { type: "message_chunk" as const, sessionId: SID, role: "agent" as const, text: "done" },
    ];
    const off = await mountApp({ events });
    expect(await off.frame()).toContain("git push origin acme-launch · Read notes");
    off.setup.renderer.destroy();
    const on = await mountApp({ events, redact: { initial: STRICT } });
    expect(await on.frame()).toContain("git ████ ██████ ███████████ · Read notes");
  });

  test("the paths in a list of edits join the dictionary", async () => {
    const app = await mountApp({
      width: 160,
      redact: { initial: { on: true, switches: ["work"] } },
      events: [
        toolCall("t1", "mcp__plugin_example_code__Edit", {
          toolName: "mcp__plugin_example_code__Edit",
          rawInput: { edits: [{ file_path: "Quaggafile", old_string: "a", new_string: "b" }] },
        }),
        { type: "user_prompt" as const, sessionId: SID, text: "see Quaggafile now" },
      ],
    });
    const f = await app.frame();
    expect(f).toContain("see ██████████ now");
  });

  test("a standalone execute-kind permission keeps its kind and shows as a command", async () => {
    const events = [
      {
        type: "permission_request" as const,
        sessionId: SID,
        toolCallId: "p1",
        title: "make deploy",
        toolKind: "execute",
        content: [],
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" as const }],
        isPlanApproval: false,
      },
    ];
    const off = await mountApp({ events });
    expect(off.view.transcript().items.find((it) => it.kind === "permission")).toMatchObject({
      toolKind: "execute",
    });
    expect(await off.frame()).toContain("make deploy");
    off.setup.renderer.destroy();
    const on = await mountApp({ events, redact: { initial: STRICT } });
    expect(await on.frame()).toContain("make ██████");
  });

  test("a subagent's tool paths join the dictionary", async () => {
    const app = await mountApp({
      width: 160,
      redact: { initial: { on: true, switches: ["work"] } },
      events: [
        { type: "subagent", sessionId: SID, childSessionId: "kid", state: "running" },
        { ...toolCall("k1", "Read", { rawInput: { file_path: "Zebrafile" } }), sessionId: "kid" },
        { type: "user_prompt" as const, sessionId: SID, text: "see Zebrafile now" },
      ],
    });
    expect(await app.frame()).toContain("see █████████ now");
  });

  test("with fences present, a click on a masked link opens the real url", async () => {
    const app = await mountApp({
      redact: { initial: STRICT },
      events: [
        {
          type: "message_chunk",
          sessionId: SID,
          role: "agent",
          text: "```sh\nnpm run tess\n```\n\nSee [ask tess](https://claude.ai/artifact/T) now",
        },
      ],
    });
    app.setup.renderer.copyToClipboardOSC52 = () => true;
    const f = await app.frameWhere((frame) => frame.includes("See"));
    expect(f).not.toContain("npm run");
    const lines = f.split("\n");
    const y = lines.findIndex((l) => l.includes("ask ████"));
    const x = (lines[y] as string).indexOf("ask ████") + 1;
    await app.setup.mockMouse.click(x, y);
    expect(app.calls.urls).toEqual(["https://claude.ai/artifact/T"]);
  });
});
