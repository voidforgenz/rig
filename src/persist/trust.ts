/**
 * Which project configs Rig obeys: `~/.rig/trust.json` maps a project root to the sha256
 * of the `.rig/config.toml` text the user trusted. Any other text, a missing or unreadable file, or
 * another version means untrusted. Reads never throw; writes are atomic.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

const VERSION = 1;
const SHA256_HEX = /^[0-9a-f]{64}$/;

export function trustPath(home: string): string {
  return join(home, "trust.json");
}

function hash(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** The stored root -> hash entries; empty when the file is missing, corrupt or another version. */
function readEntries(home: string): Map<string, string> {
  const entries = new Map<string, string>();
  try {
    const raw: unknown = JSON.parse(readFileSync(trustPath(home), "utf8"));
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return entries;
    const { v, projects } = raw as { v?: unknown; projects?: unknown };
    if (v !== VERSION) return entries;
    if (typeof projects !== "object" || projects === null || Array.isArray(projects)) {
      return entries;
    }
    // Own keys only, so no inherited name (`constructor`, `__proto__`) ever reads as an entry.
    for (const [root, value] of Object.entries(projects)) {
      if (typeof value === "string" && SHA256_HEX.test(value)) entries.set(root, value);
    }
  } catch {
    // untrusted
  }
  return entries;
}

/**
 * True only when trust.json holds, for exactly this root, the sha256 of exactly this text. A
 * relative root (`.`) could name any project, so it is never trusted.
 */
export function isTrusted(home: string, root: string, text: string): boolean {
  return isAbsolute(root) && readEntries(home).get(root) === hash(text);
}

/**
 * Trusts this text for this root. Re-reads first so other projects' entries survive, and renames a
 * temp file over trust.json so no reader sees half a file. Disk errors throw.
 */
export function trustProject(home: string, root: string, text: string): void {
  if (!isAbsolute(root)) throw new Error(`not an absolute project root: ${root}`);
  const entries = readEntries(home);
  entries.set(root, hash(text));
  const file = { v: VERSION, projects: Object.fromEntries(entries) };
  mkdirSync(home, { recursive: true });
  const path = trustPath(home);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, path);
}
