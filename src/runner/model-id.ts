/**
 * Model ids in config are Hugging Face `owner/repo:quant`, e.g.
 * `unsloth/Qwen3.6-35B-A3B-GGUF:UD-Q4_K_M`. This module parses them, derives the name requests and
 * router preset sections use (`alias`), and the short names the UI shows (`displayNames`).
 */

/** ~5 GB loaded against Qwen3-Coder-30B's ~19 GB; picked by eval. */
export const DEFAULT_OBSERVER_MODEL = "unsloth/Qwen3-4B-Instruct-2507-GGUF:Q4_K_M";
export const DEFAULT_LOCAL_MODEL = "unsloth/Qwen3.6-35B-A3B-GGUF:UD-Q4_K_M";

export interface ModelId {
  owner: string;
  /** `owner/name`, the Hugging Face repo. */
  repo: string;
  name: string;
  quant: string;
  id: string;
}

export type ParsedModelId = { ok: true; value: ModelId } | { ok: false; error: string };

/** Characters Hugging Face allows in owner, repo and quant names. */
const PART = "[A-Za-z0-9][A-Za-z0-9._-]*";
const ID = new RegExp(`^(${PART})/(${PART}):(${PART})$`);

export function parseModelId(s: string): ParsedModelId {
  const m = ID.exec(s);
  if (!m) {
    return {
      ok: false,
      error: `${JSON.stringify(s)} is not a model id; expected owner/repo:quant, e.g. ${DEFAULT_LOCAL_MODEL}`,
    };
  }
  const [, owner, name, quant] = m as unknown as [string, string, string, string];
  return { ok: true, value: { owner, repo: `${owner}/${name}`, name, quant, id: s } };
}

function mustParse(id: string): ModelId {
  const r = parseModelId(id);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

/**
 * The name requests send as `model` and the preset file uses as a section name:
 * `owner~name~quant`, lowercased. `~` is URL- and INI-safe and cannot appear in an id, so two ids
 * never merge (owner `a_b` + name `c` vs owner `a` + name `b_c`). Ids differing only by letter case
 * share an alias; Hugging Face repos are case-insensitive in practice.
 */
export function alias(id: string): string {
  const { owner, name, quant } = mustParse(id);
  return `${owner}~${name}~${quant}`.toLowerCase();
}

/**
 * Short name per id: owner, a trailing `-GGUF` and the quant dropped (`Qwen3.6-35B-A3B`). Ids whose
 * short names collide get the quant back after a space (`Qwen3.6-35B-A3B UD-Q4_K_M`). An id that does
 * not parse is shown as itself.
 */
export function displayNames(ids: readonly string[]): Map<string, string> {
  const base = new Map<string, { short: string; quant: string }>();
  for (const id of ids) {
    const r = parseModelId(id);
    base.set(
      id,
      r.ok
        ? { short: r.value.name.replace(/-GGUF$/i, ""), quant: r.value.quant }
        : { short: id, quant: "" },
    );
  }
  const counts = new Map<string, number>();
  for (const { short } of base.values()) counts.set(short, (counts.get(short) ?? 0) + 1);
  const out = new Map<string, string>();
  for (const [id, { short, quant }] of base) {
    out.set(id, (counts.get(short) ?? 0) > 1 && quant ? `${short} ${quant}` : short);
  }
  return out;
}

export const HF_URL = "https://huggingface.co";

export function fileUrl(repo: string, file: string, hubUrl = HF_URL): string {
  return `${hubUrl}/${repo}/resolve/main/${file}`;
}
