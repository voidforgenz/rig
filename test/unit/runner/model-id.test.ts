import { describe, expect, test } from "bun:test";
import {
  alias,
  DEFAULT_LOCAL_MODEL,
  DEFAULT_OBSERVER_MODEL,
  displayNames,
  fileUrl,
  parseModelId,
} from "../../../src/runner/model-id.ts";

const LOCAL = "unsloth/Qwen3.6-35B-A3B-GGUF:UD-Q4_K_M";

function parsed(id: string) {
  const r = parseModelId(id);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

describe("parseModelId", () => {
  test("splits owner, repo, name and quant", () => {
    expect(parsed(LOCAL)).toEqual({
      owner: "unsloth",
      repo: "unsloth/Qwen3.6-35B-A3B-GGUF",
      name: "Qwen3.6-35B-A3B-GGUF",
      quant: "UD-Q4_K_M",
      id: LOCAL,
    });
  });

  test("the two defaults parse", () => {
    expect(parseModelId(DEFAULT_OBSERVER_MODEL).ok).toBe(true);
    expect(parseModelId(DEFAULT_LOCAL_MODEL).ok).toBe(true);
    expect(DEFAULT_OBSERVER_MODEL).toBe("unsloth/Qwen3-4B-Instruct-2507-GGUF:Q4_K_M");
    expect(DEFAULT_LOCAL_MODEL).toBe(LOCAL);
  });

  test.each([
    ["an id with no slash", "qwen3-coder:latest"],
    ["a missing quant", "unsloth/Qwen3-GGUF"],
    ["an empty quant", "unsloth/Qwen3-GGUF:"],
    ["an empty owner", "/Qwen3-GGUF:Q4_K_M"],
    ["an empty name", "unsloth/:Q4_K_M"],
    ["an empty string", ""],
    ["whitespace inside", "unsloth/Qwen3 GGUF:Q4_K_M"],
    ["surrounding whitespace", " unsloth/Qwen3-GGUF:Q4_K_M"],
    ["a second slash", "a/b/c:Q4_K_M"],
    ["a second colon", "unsloth/Qwen3-GGUF:Q4:K"],
  ])("rejects %s", (_label, id) => {
    const r = parseModelId(id);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain(JSON.stringify(id));
  });
});

describe("alias", () => {
  test("is lowercase and only [a-z0-9._~-]", () => {
    expect(alias(LOCAL)).toBe("unsloth~qwen3.6-35b-a3b-gguf~ud-q4_k_m");
    expect(alias(LOCAL)).toMatch(/^[a-z0-9._~-]+$/);
  });

  test("differs by owner, name and quant", () => {
    const ids = [
      LOCAL,
      "other/Qwen3.6-35B-A3B-GGUF:UD-Q4_K_M",
      "unsloth/Qwen3.6-35B-A3B-GGUF:Q8_0",
      "unsloth/Qwen3.6-35B-A3B:UD-Q4_K_M",
    ];
    expect(new Set(ids.map(alias)).size).toBe(ids.length);
  });

  test("owner and name underscores cannot merge two ids", () => {
    expect(alias("a_b/c:Q4")).not.toBe(alias("a/b_c:Q4"));
  });

  test("throws on an invalid id", () => {
    expect(() => alias("qwen3-coder:latest")).toThrow();
  });
});

describe("displayNames", () => {
  test("drops owner, -GGUF and quant", () => {
    const names = displayNames([LOCAL, DEFAULT_OBSERVER_MODEL]);
    expect(names.get(LOCAL)).toBe("Qwen3.6-35B-A3B");
    expect(names.get(DEFAULT_OBSERVER_MODEL)).toBe("Qwen3-4B-Instruct-2507");
  });

  test("adds the quant back, after a space, only to the colliding ids", () => {
    const a = "unsloth/Qwen3.6-35B-A3B-GGUF:UD-Q4_K_M";
    const b = "unsloth/Qwen3.6-35B-A3B-GGUF:Q8_0";
    const c = "unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF:Q4_K_M";
    const names = displayNames([a, b, c]);
    expect(names.get(a)).toBe("Qwen3.6-35B-A3B UD-Q4_K_M");
    expect(names.get(b)).toBe("Qwen3.6-35B-A3B Q8_0");
    expect(names.get(c)).toBe("Qwen3-Coder-30B-A3B-Instruct");
  });

  test("same name from two owners and the same quant stays ambiguous but unique per id key", () => {
    const names = displayNames(["a/M-GGUF:Q4", "b/M-GGUF:Q4"]);
    expect(names.size).toBe(2);
  });

  test("a duplicate id is one entry", () => {
    expect(displayNames([LOCAL, LOCAL]).size).toBe(1);
    expect(displayNames([LOCAL, LOCAL]).get(LOCAL)).toBe("Qwen3.6-35B-A3B");
  });

  test("an unparseable id shows as itself", () => {
    expect(displayNames(["qwen3-coder:latest"]).get("qwen3-coder:latest")).toBe(
      "qwen3-coder:latest",
    );
  });
});

describe("fileUrl", () => {
  test("points at the main branch resolve path", () => {
    expect(fileUrl("unsloth/Qwen3-GGUF", "Qwen3-Q4_K_M.gguf")).toBe(
      "https://huggingface.co/unsloth/Qwen3-GGUF/resolve/main/Qwen3-Q4_K_M.gguf",
    );
  });
});
