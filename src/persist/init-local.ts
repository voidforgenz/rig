/**
 * `rig init-local`: scaffolds the local profile's Claude config dir with short rules
 * and no skills. It never touches a dir that already exists; the user edits it from there.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOCAL_MODELS_NOTE, localModelsAvailable } from "../platform/local-models.ts";

export const LOCAL_RULES = `# Local profile rules

You are running on a local model with a small context window.

- Do only what was asked. Keep answers short.
- Read only the files you need, and only the parts you need of large files.
- Make the smallest change that works. Leave nearby code alone.
- Run the project's tests after a change and report what actually happened.
- If the task is unclear or looks risky, stop and ask.
`;

export function localConfigDir(home: string): string {
  return join(home, "local-claude");
}

export function initLocal(
  home: string,
  platform: NodeJS.Platform = process.platform,
): { ok: boolean; message: string } {
  if (!localModelsAvailable(platform)) return { ok: false, message: LOCAL_MODELS_NOTE };
  const dir = localConfigDir(home);
  mkdirSync(home, { recursive: true });
  try {
    // Not recursive: failing on an existing path is the refusal.
    mkdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return {
      ok: false,
      message: `${dir} already exists, so nothing was changed. Move it away first to start again.`,
    };
  }
  writeFileSync(join(dir, "CLAUDE.md"), LOCAL_RULES);
  return {
    ok: true,
    message: `Created ${dir} with short rules in CLAUDE.md and no skills. Edit it as you like.`,
  };
}
