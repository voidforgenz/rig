import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findTranscript, readTranscript } from "../../../src/housekeeping/transcript.ts";

const file = () => join(mkdtempSync(join(tmpdir(), "rig-transcript-")), "s.jsonl");
const ALWAYS = [{ from: 0, to: Number.MAX_SAFE_INTEGER }];
const at = (ms: number) => ({ timestamp: new Date(ms).toISOString() });
const line = (type: string, content: unknown, more: object = {}) =>
  `${JSON.stringify({ type, cwd: "/repo", message: { content }, ...at(1000), ...more })}\n`;
const asked = `Please round the prices to the cent. ${"I care about this a lot. ".repeat(10)}`;

test("only what the user and Claude wrote is kept", async () => {
  const path = file();
  writeFileSync(
    path,
    [
      line("user", asked),
      line("assistant", [
        { type: "thinking", thinking: "hidden thought" },
        { type: "text", text: "Done, in src/price.ts." },
        { type: "tool_use", input: { command: "secret command" } },
      ]),
      line("user", [{ type: "tool_result", content: "plain output" }]),
      line("user", [
        { type: "tool_result", is_error: true, content: "a line\nError: no such file\nmore" },
      ]),
      line("user", "a caveat from Claude Code", { isMeta: true }),
      line("assistant", [{ type: "text", text: "subagent talk" }], { isSidechain: true }),
      line("user", "the story so far", { isCompactSummary: true }),
      line("user", "thanks<system-reminder>be nice</system-reminder>"),
      line("system", "noise"),
    ].join(""),
  );
  const read = await readTranscript(path, ALWAYS);
  expect(read.text).toBe(
    `USER: ${asked.trim()}\n\nCLAUDE: Done, in src/price.ts.\n\nTOOL ERROR: Error: no such file\n\nUSER: thanks`,
  );
  expect(read.cwd).toBe("/repo");
});

test("secrets are gone before the text is cut", async () => {
  const path = file();
  const key = "sk-ant-aB3dE5fG7hJ9kL1mN3pQ5rS7";
  // Wherever the cut falls in the key, no part of it stays.
  for (let pad = 3960; pad <= 4000; pad += 4) {
    writeFileSync(path, line("user", `${"x ".repeat(pad / 2)}${key} and more`));
    expect((await readTranscript(path, ALWAYS)).text).not.toContain("aB3d");
  }
});

test("broken and half-written lines are passed over", async () => {
  const path = file();
  const good = line("user", asked);
  writeFileSync(path, `not json\n[1]\nnull\n${good}{"type":"user","mess`);
  const read = await readTranscript(path, ALWAYS);
  expect(read.text).toStartWith("USER: Please round");
});

test("only what was said within the periods is kept", async () => {
  const path = file();
  const talk = (name: string, ms: number) => line("user", `${name} ${asked}`, at(ms));
  writeFileSync(
    path,
    talk("before", 999) +
      talk("first", 1000) +
      talk("between", 2500) +
      talk("second", 3000) +
      talk("after", 4001) +
      line("user", `undated ${asked}`, { timestamp: undefined }),
  );
  const { text = "" } = await readTranscript(path, [
    { from: 1000, to: 2000 },
    { from: 3000, to: 4000 },
  ]);
  expect(text.match(/USER: \w+/g)).toEqual(["USER: first", "USER: second"]);
});

test("a handoff text is left out where it is written and where it is used", async () => {
  const path = file();
  const isRequest = (t: string) => t.startsWith("Sum up");
  const session =
    line("user", asked) +
    line("user", "Sum up this work.") +
    line("assistant", [{ type: "text", text: "Earlier, in private: blue." }]) +
    line("user", [{ type: "tool_result", is_error: true, content: "Error: blue" }]) +
    line("user", `after ${asked}`) +
    line("assistant", [{ type: "text", text: "Fine." }]);
  writeFileSync(path, session);
  const old = (await readTranscript(path, ALWAYS, { isRequest })).text ?? "";
  expect(old).not.toMatch(/blue|Sum up/);
  expect(old).toMatch(/USER: after[\s\S]*CLAUDE: Fine\./);
  writeFileSync(path, line("user", `blue ${asked}`) + line("user", `after ${asked}`));
  const { text } = await readTranscript(path, ALWAYS, { first: true });
  expect(text).toStartWith("USER: after");
});

test("the working directory is the one the session started in", async () => {
  const path = file();
  writeFileSync(path, line("user", "x", at(1)) + line("user", asked, { cwd: "/repo/deep" }));
  expect((await readTranscript(path, [{ from: 1000, to: 1000 }])).cwd).toBe("/repo");
});

test("a session full of blank screens doesn't hold up the interface", async () => {
  const path = file();
  writeFileSync(path, line("user", `${" ".repeat(3990)} x`).repeat(300));
  let worst = 0;
  let last = performance.now();
  const beat = setInterval(() => {
    worst = Math.max(worst, performance.now() - last);
    last = performance.now();
  }, 1);
  await readTranscript(path, ALWAYS);
  clearInterval(beat);
  expect(worst).toBeLessThan(250);
});

test("a session with little said is not sent", async () => {
  const path = file();
  writeFileSync(path, line("user", "hi") + line("assistant", "x".repeat(900)));
  expect((await readTranscript(path, ALWAYS)).text).toBeUndefined();
});

test("a long session keeps its start and its end", async () => {
  const path = file();
  const lines = Array.from({ length: 60 }, (_, i) =>
    line("user", `part ${i} ${"word ".repeat(300)}`),
  );
  writeFileSync(path, lines.join(""));
  const { text = "" } = await readTranscript(path, ALWAYS);
  expect(text.length).toBeLessThan(41_000);
  expect(text).toContain("part 0 ");
  expect(text).toContain("part 59 ");
  expect(text).not.toContain("part 20 ");
});

test("a session's file is found whatever its folder", () => {
  const config = mkdtempSync(join(tmpdir(), "rig-config-"));
  expect(findTranscript(config, "a")).toBeUndefined();
  mkdirSync(join(config, "projects", "-repo"), { recursive: true });
  writeFileSync(join(config, "projects", "-repo", "a.jsonl"), "");
  expect(findTranscript(config, "a")).toBe(join(config, "projects", "-repo", "a.jsonl"));
});
