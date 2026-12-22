/** The names redacted mode masks, gathered at boot and only ever added to. */
import { basename } from "node:path";
import type { Identity } from "../git/identity.ts";
import { type Dictionary, emptyDictionary } from "../privacy/redact.ts";
import type { TranscriptItem } from "./transcript.ts";

export interface DictionaryInput {
  home?: string;
  username?: string;
  hostname?: string;
  cwd: string;
  projectRoot?: string;
  identity: Identity;
  branch?: string;
}

const uniq = (items: (string | undefined)[]): string[] => [
  ...new Set(items.filter((s): s is string => !!s)),
];

export function buildDictionary(input: DictionaryInput): Dictionary {
  const { identity } = input;
  const host = input.hostname;
  return {
    ...emptyDictionary(),
    ...(input.home ? { home: input.home } : {}),
    ...(input.username ? { username: input.username } : {}),
    hostnames: uniq([host, host?.split(".")[0]]),
    ...(identity.name ? { gitName: identity.name } : {}),
    ...(identity.email ? { gitEmail: identity.email } : {}),
    ...(input.projectRoot ? { projectRoot: input.projectRoot } : {}),
    projectNames: uniq([input.cwd, input.projectRoot].map((p) => (p ? basename(p) : undefined))),
    branches: uniq([input.branch]),
    remoteNames: uniq(identity.remotes.flatMap((r) => [r.owner, r.repo])),
  };
}

/**
 * The paths a tool call names: its input's `file_path`, `path` and `notebook_path`, each
 * `edits[].file_path`, and its diffs.
 */
export function toolPathsOf(item: TranscriptItem): string[] {
  if (item.kind !== "tool") return [];
  const input =
    typeof item.rawInput === "object" && item.rawInput !== null
      ? (item.rawInput as Record<string, unknown>)
      : {};
  const fromInput = [input.file_path, input.path, input.notebook_path].map((v) =>
    typeof v === "string" ? v : undefined,
  );
  const fromEdits = (Array.isArray(input.edits) ? input.edits : []).map((e: unknown) => {
    const path =
      typeof e === "object" && e !== null ? (e as Record<string, unknown>).file_path : undefined;
    return typeof path === "string" ? path : undefined;
  });
  const fromDiffs = item.content.map((c) => (c.type === "diff" ? c.path : undefined));
  return uniq([...fromInput, ...fromEdits, ...fromDiffs]);
}

/** Additions only, deduped. Returns `dict` itself when nothing is new, so memos don't churn. */
export function extendDictionary(
  dict: Dictionary,
  additions: { branches?: string[]; sessionIds?: string[]; toolPaths?: string[] },
): Dictionary {
  let changed = false;
  const merge = (have: string[], add: string[] | undefined): string[] => {
    const fresh = uniq(add ?? []).filter((s) => !have.includes(s));
    if (fresh.length === 0) return have;
    changed = true;
    return [...have, ...fresh];
  };
  const next = {
    ...dict,
    branches: merge(dict.branches, additions.branches),
    sessionIds: merge(dict.sessionIds, additions.sessionIds),
    toolPaths: merge(dict.toolPaths, additions.toolPaths),
  };
  return changed ? next : dict;
}
