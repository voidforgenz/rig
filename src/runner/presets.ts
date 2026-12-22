/**
 * The router preset file llama-server reads with `--models-preset`. INI as
 * llama.cpp b12110 parses it: `version = 1`, a `[*]` section for every model, then one
 * section per model named by its alias, keys being CLI flags without dashes. The observer gets a 16K
 * context and local models 64K; a model in both roles gets one section at 64K. The fingerprint lets a
 * later start tell whether the running server was started from the same text.
 */
import { createHash } from "node:crypto";
import { alias } from "./model-id.ts";

export interface ModelEntry {
  /** `owner/repo:quant`. */
  id: string;
  /** The local GGUF file. */
  path: string;
  /** A `.jinja` chat template overriding the model's own. */
  chatTemplate?: string;
}

export interface PresetModels {
  observer: ModelEntry;
  locals: readonly ModelEntry[];
}

export const LOCAL_CTX = 65_536;
const OBSERVER_CTX = 16_384;

/** INI values are one line; a line break would let a path add its own keys or sections. */
function value(v: string): string {
  if (/[\r\n]/.test(v)) throw new Error(`preset value has a line break: ${JSON.stringify(v)}`);
  return v;
}

export function buildPreset({ observer, locals }: PresetModels): string {
  const sections = new Map<string, { entry: ModelEntry; ctx: number }>();
  const observerAlias = alias(observer.id);
  sections.set(observerAlias, { entry: observer, ctx: OBSERVER_CTX });
  for (const local of locals) {
    const name = alias(local.id);
    const prior = sections.get(name);
    if (name === observerAlias && prior?.ctx === OBSERVER_CTX) {
      const chatTemplate = local.chatTemplate ?? prior.entry.chatTemplate;
      sections.set(name, { entry: { ...local, chatTemplate }, ctx: LOCAL_CTX });
    } else if (!prior) {
      sections.set(name, { entry: local, ctx: LOCAL_CTX });
    }
  }

  const lines = ["version = 1", "", "[*]", "flash-attn = on", "n-gpu-layers = 99", ""];
  for (const [name, { entry, ctx }] of sections) {
    lines.push(`[${name}]`, `model = ${value(entry.path)}`, `c = ${ctx}`);
    if (entry.chatTemplate) lines.push(`chat-template-file = ${value(entry.chatTemplate)}`);
    lines.push("");
  }
  return lines.join("\n");
}

/** sha256 hex of the preset text. */
export function fingerprint(ini: string): string {
  return createHash("sha256").update(ini).digest("hex");
}
