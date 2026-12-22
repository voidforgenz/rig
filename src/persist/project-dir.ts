/**
 * A project's own Rig folder: `<root>/.rig/`, holding the notes, score and config. Its
 * gitignore keeps the per-machine files out of the repo; config.toml is meant to be committed.
 */
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const GITIGNORE = `# Written by Rig. config.toml is meant to be committed; the rest is per machine.
notes.md
score.json
open-loops.md
*.tmp
`;

export function projectDir(root: string): string {
  return join(root, ".rig");
}

const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/**
 * True when the project's `.rig/` is Rig's own home (Rig started in `~` with the default home):
 * then there is no project layer, and nothing moves into it.
 */
export function isRigHome(root: string, home: string): boolean {
  return real(projectDir(root)) === real(home);
}

/** Creates `.rig/`, and its `.gitignore` only when there is none. Disk errors throw. */
export function ensureProjectDir(root: string): void {
  const dir = projectDir(root);
  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(join(dir, ".gitignore"), GITIGNORE, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}
