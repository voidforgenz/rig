import { describe, expect, test } from "bun:test";
import {
  commandAt,
  commandSpans,
  completeAt,
  presentAgentCommands,
} from "../../../src/state/commands.ts";
import { isRigCommand, matchCommands, RIG_COMMANDS } from "../../../src/ui/commands.ts";

test("/redact is Rig's, listed with its description, and never sent to the agent", () => {
  expect(RIG_COMMANDS).toContainEqual({
    name: "redact",
    description: "Hide paths, names and secrets on screen",
  });
  expect(isRigCommand("/redact")).toBe("redact");
  expect(matchCommands("redact", []).map((m) => m.source)).toEqual(["rig"]);
});

test("/local is Rig's, never sent to the agent", () => {
  expect(isRigCommand("/local")).toBe("local");
});

test("/exit is Rig's /quit, so it never reaches the agent", () => {
  expect(isRigCommand("/exit")).toBe("quit");
});

const agent = [
  { name: "compact", description: "Compact the conversation" },
  { name: "context", description: "Show context" },
  { name: "commit-commands:commit", description: "Create a commit" },
  { name: "init", description: "Init CLAUDE.md" },
];

describe("slash command completion", () => {
  test("prefix matches come first, then substring matches; rig commands are tagged", () => {
    const names = matchCommands("co", agent).map((m) => m.name);
    expect(names.slice(0, 3)).toEqual(["compact", "context", "commit-commands:commit"]);
    expect(matchCommands("commit", agent).map((m) => m.name)).toEqual(["commit-commands:commit"]);
    expect(matchCommands("handoff", agent)).toEqual([
      expect.objectContaining({ name: "handoff", source: "rig" }),
    ]);
  });

  test("an exact name outranks longer names that share the prefix", () => {
    expect(matchCommands("mode", agent)[0]?.name).toBe("mode");
  });

  test("an empty query lists rig commands first, then the agent's", () => {
    const all = matchCommands("", agent);
    expect(all).toHaveLength(RIG_COMMANDS.length + agent.length);
    expect(all[0]?.source).toBe("rig");
  });

  test("the word at the cursor completes anywhere in the text", () => {
    expect(commandAt("/co", 3)).toEqual({ start: 0, end: 3, query: "co", atStart: true });
    expect(commandAt("can you /re", 11)).toEqual({
      start: 8,
      end: 11,
      query: "re",
      atStart: false,
    });
    expect(commandAt("line one\n/do", 12)).toEqual({
      start: 9,
      end: 12,
      query: "do",
      atStart: false,
    });
    expect(commandAt("  /mo", 5)?.atStart).toBe(true);
    expect(commandAt("hi /", 4)).toEqual({ start: 3, end: 4, query: "", atStart: false });
  });

  test("no word when the slash is inside a word, a path, or the cursor isn't at its end", () => {
    expect(commandAt("a/b", 3)).toBeUndefined();
    expect(commandAt("see /var/log", 12)).toBeUndefined();
    expect(commandAt("can /review it", 7)).toBeUndefined();
    expect(commandAt("plain words", 5)).toBeUndefined();
    expect(commandAt("", 0)).toBeUndefined();
  });

  test("completing splices the name in place, with one space after it", () => {
    const w = commandAt("can you /rel and more", 12);
    expect(w).toBeDefined();
    if (!w) return;
    expect(completeAt("can you /rel and more", w, "reload")).toEqual({
      text: "can you /reload and more",
      cursor: 16,
    });
    const end = commandAt("go /d", 5);
    if (!end) throw new Error("no word");
    expect(completeAt("go /d", end, "do")).toEqual({ text: "go /do ", cursor: 7 });
  });

  test("spans: known names at the start, only the agent's mid-sentence", () => {
    const rig = ["model", "reload", "quit", "exit"];
    const agentNames = ["do", "review", "commit-commands:commit"];
    const text = "/model then /do it, /review. /reload /nope /var/log a/b /commit-commands:commit";
    const spans = commandSpans(text, rig, agentNames).map((s) => text.slice(s.start, s.end));
    expect(spans).toEqual(["/model", "/do", "/review", "/commit-commands:commit"]);
    expect(commandSpans("  /do x", rig, agentNames)).toEqual([{ start: 2, end: 5 }]);
    expect(commandSpans("/exit", rig, agentNames)).toEqual([{ start: 0, end: 5 }]);
    expect(commandSpans("", rig, agentNames)).toEqual([]);
  });

  test("rig handles clear even though the agent never lists it", () => {
    expect(matchCommands("clear", agent).map((m) => [m.name, m.source])).toEqual([
      ["clear", "rig"],
    ]);
  });
});

describe("presentAgentCommands", () => {
  const c = (name: string, description = "") => ({ name, description });

  test("renames a bundled skill when no plain one exists, keeping its description", () => {
    expect(presentAgentCommands([c("rig-skills:do", "Plan it")])).toEqual([c("do", "Plan it")]);
  });

  test("drops the bundled skill when a plain one has the name", () => {
    expect(presentAgentCommands([c("rig-skills:do", "a"), c("do", "b")])).toEqual([c("do", "b")]);
  });

  test("leaves other plugin prefixes and plain names alone", () => {
    const list = [c("other:do"), c("compact"), c("rig-skills")];
    expect(presentAgentCommands(list)).toEqual(list);
  });

  test("keeps order", () => {
    expect(
      presentAgentCommands([c("a"), c("rig-skills:b"), c("c"), c("rig-skills:a")]).map(
        (x) => x.name,
      ),
    ).toEqual(["a", "b", "c"]);
  });

  test("the menu shows the name once", () => {
    const names = matchCommands("do", presentAgentCommands([c("rig-skills:do"), c("do")]))
      .filter((m) => m.name === "do" || m.name.endsWith(":do"))
      .map((m) => m.name);
    expect(names).toEqual(["do"]);
  });
});
