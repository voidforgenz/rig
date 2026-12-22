import type { GitRun } from "../platform/run.ts";
/** Who the developer is to git: the names redacted mode masks. Never throws. */

export interface Identity {
  name?: string;
  email?: string;
  remotes: { owner: string; repo: string }[];
}

async function out(run: GitRun, args: string[]): Promise<string | undefined> {
  try {
    const r = await run(args);
    const text = r.code === 0 ? r.stdout.trim() : "";
    return text || undefined;
  } catch {
    return undefined;
  }
}

/** `https://host/owner/repo(.git)`, `ssh://git@host[:port]/owner/repo(.git)`, `git@host:owner/repo(.git)`. */
function parseRemote(url: string): { owner: string; repo: string } | undefined {
  const m =
    /^[a-z][a-z0-9+.-]*:\/\/[^/]+\/(?:.*\/)?([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(url) ??
    /^[^@/\s]+@[^:/\s]+:(?:.*\/)?([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url);
  return m?.[1] && m[2] ? { owner: m[1], repo: m[2] } : undefined;
}

export async function readIdentity(run: GitRun): Promise<Identity> {
  const [name, email, remoteOut] = await Promise.all([
    out(run, ["config", "user.name"]),
    out(run, ["config", "user.email"]),
    out(run, ["remote", "-v"]),
  ]);
  const remotes: Identity["remotes"] = [];
  const seen = new Set<string>();
  for (const line of (remoteOut ?? "").split("\n")) {
    const url = line.split(/\s+/)[1];
    const parsed = url ? parseRemote(url) : undefined;
    if (!parsed) continue;
    const key = `${parsed.owner}/${parsed.repo}`;
    if (seen.has(key)) continue;
    seen.add(key);
    remotes.push(parsed);
  }
  return { ...(name ? { name } : {}), ...(email ? { email } : {}), remotes };
}
