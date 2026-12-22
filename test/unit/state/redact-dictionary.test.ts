import { describe, expect, test } from "bun:test";
import {
  buildDictionary,
  extendDictionary,
  toolPathsOf,
} from "../../../src/state/redact-dictionary.ts";
import type { TranscriptItem } from "../../../src/state/transcript.ts";

const base = {
  home: "/Users/tess",
  username: "tess",
  hostname: "tess-mbp.local",
  cwd: "/Users/tess/code/acme",
  identity: {
    name: "Tess Tester",
    email: "tess@example.com",
    remotes: [{ owner: "acme-org", repo: "acme-api" }],
  },
};

describe("buildDictionary", () => {
  test("collects who and where", () => {
    const d = buildDictionary({
      ...base,
      projectRoot: "/Users/tess/code/acme-mono",
      branch: "feat/x",
    });
    expect(d.home).toBe("/Users/tess");
    expect(d.username).toBe("tess");
    expect(d.hostnames).toEqual(["tess-mbp.local", "tess-mbp"]);
    expect(d.gitName).toBe("Tess Tester");
    expect(d.gitEmail).toBe("tess@example.com");
    expect(d.projectRoot).toBe("/Users/tess/code/acme-mono");
    expect(d.projectNames).toEqual(["acme", "acme-mono"]);
    expect(d.branches).toEqual(["feat/x"]);
    expect(d.remoteNames).toEqual(["acme-org", "acme-api"]);
    expect(d.sessionIds).toEqual([]);
    expect(d.toolPaths).toEqual([]);
  });

  test("dedupes basenames and hostnames without a dot", () => {
    const d = buildDictionary({
      ...base,
      hostname: "tessbook",
      projectRoot: "/elsewhere/acme",
      identity: { remotes: [{ owner: "acme", repo: "acme" }] },
    });
    expect(d.hostnames).toEqual(["tessbook"]);
    expect(d.projectNames).toEqual(["acme"]);
    expect(d.remoteNames).toEqual(["acme"]);
    expect(d.gitName).toBeUndefined();
  });

  test("missing pieces are left out", () => {
    const d = buildDictionary({ cwd: "/", identity: { remotes: [] } });
    expect(d.home).toBeUndefined();
    expect(d.username).toBeUndefined();
    expect(d.hostnames).toEqual([]);
    expect(d.projectNames).toEqual([]);
    expect(d.branches).toEqual([]);
  });
});

describe("toolPathsOf", () => {
  const tool = (rawInput: unknown, content: unknown[] = []) =>
    ({
      kind: "tool",
      key: "tool:t",
      toolCallId: "t",
      title: "Edit",
      status: "completed",
      content,
      rawInput,
    }) as TranscriptItem;
  test("file_path, path and notebook_path from the input, and diff paths", () => {
    const item = tool({ file_path: "/a/b.ts", path: "src", notebook_path: "n.ipynb", x: "/no" }, [
      { type: "diff", path: "/a/c.ts", oldText: null, newText: "" },
      { type: "text", text: "/not/a/path" },
    ]);
    expect(toolPathsOf(item)).toEqual(["/a/b.ts", "src", "n.ipynb", "/a/c.ts"]);
  });
  test("each file_path in a list of edits", () => {
    const item = tool({ edits: [{ file_path: "a.ts" }, { file_path: "b/c.md" }, { x: 1 }, 3] });
    expect(toolPathsOf(item)).toEqual(["a.ts", "b/c.md"]);
  });
  test("nothing from other rows, or a missing or odd input", () => {
    expect(toolPathsOf({ kind: "user", key: "u", text: "/a/b.ts" })).toEqual([]);
    expect(toolPathsOf(tool(undefined))).toEqual([]);
    expect(toolPathsOf(tool({ file_path: 3, path: "" }))).toEqual([]);
  });
});

describe("extendDictionary", () => {
  const d = buildDictionary({ ...base, branch: "feat/x" });

  test("adds and dedupes", () => {
    const e = extendDictionary(d, {
      branches: ["feat/x", "feat/y"],
      sessionIds: ["s1"],
      toolPaths: ["/a/b"],
    });
    expect(e).not.toBe(d);
    expect(e.branches).toEqual(["feat/x", "feat/y"]);
    expect(e.sessionIds).toEqual(["s1"]);
    expect(e.toolPaths).toEqual(["/a/b"]);
    expect(d.branches).toEqual(["feat/x"]);
  });

  test("returns the same object when nothing is new", () => {
    expect(extendDictionary(d, {})).toBe(d);
    expect(extendDictionary(d, { branches: ["feat/x"], sessionIds: [], toolPaths: [] })).toBe(d);
  });
});
