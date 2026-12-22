import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { buildPreset, fingerprint } from "../../../src/runner/presets.ts";

const OBS = "unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF:Q4_K_M";
const LOCAL = "unsloth/Qwen3.6-35B-A3B-GGUF:UD-Q4_K_M";
const DENSE = "someone/Dense-27B-GGUF:Q8_0";

describe("buildPreset", () => {
  test("exact text for an observer and two locals, one with a chat template", () => {
    const ini = buildPreset({
      observer: { id: OBS, path: "/h/.rig/models/coder.gguf" },
      locals: [
        { id: LOCAL, path: "/h/.rig/models/qwen36.gguf" },
        { id: DENSE, path: "/h/.rig/models/dense.gguf", chatTemplate: "/h/t/qwen.jinja" },
      ],
    });
    expect(ini).toBe(
      [
        "version = 1",
        "",
        "[*]",
        "flash-attn = on",
        "n-gpu-layers = 99",
        "",
        "[unsloth~qwen3-coder-30b-a3b-instruct-gguf~q4_k_m]",
        "model = /h/.rig/models/coder.gguf",
        "c = 16384",
        "",
        "[unsloth~qwen3.6-35b-a3b-gguf~ud-q4_k_m]",
        "model = /h/.rig/models/qwen36.gguf",
        "c = 65536",
        "",
        "[someone~dense-27b-gguf~q8_0]",
        "model = /h/.rig/models/dense.gguf",
        "c = 65536",
        "chat-template-file = /h/t/qwen.jinja",
        "",
      ].join("\n"),
    );
  });

  test("an observer that is also a local gets one section with the local context size", () => {
    const ini = buildPreset({
      observer: { id: LOCAL, path: "/m/q.gguf" },
      locals: [{ id: LOCAL, path: "/m/q.gguf", chatTemplate: "/t.jinja" }],
    });
    expect(ini.match(/^\[unsloth~qwen3\.6/gm)).toHaveLength(1);
    expect(ini).toContain("c = 65536\nchat-template-file = /t.jinja\n");
    expect(ini).not.toContain("16384");
  });

  test("a repeated local is listed once", () => {
    const ini = buildPreset({
      observer: { id: OBS, path: "/m/o.gguf" },
      locals: [
        { id: LOCAL, path: "/m/q.gguf" },
        { id: LOCAL, path: "/m/q.gguf" },
      ],
    });
    expect(ini.match(/^\[unsloth~qwen3\.6/gm)).toHaveLength(1);
  });

  test("a path with a line break is refused", () => {
    expect(() =>
      buildPreset({ observer: { id: OBS, path: "/m/o.gguf\n[*]" }, locals: [] }),
    ).toThrow(/line break/);
  });
});

test("fingerprint is the sha256 hex of the text", () => {
  expect(fingerprint("abc")).toBe(createHash("sha256").update("abc").digest("hex"));
  expect(fingerprint("abc")).not.toBe(fingerprint("abd"));
});
