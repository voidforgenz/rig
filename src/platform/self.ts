/** How Rig starts another copy of itself: the adapter child, run as `rig` in adapter mode. */
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * True in a binary built by `scripts/build.ts`. A build-time constant rather than a check of the
 * `/$bunfs/` (macOS) or `B:\~BUN\` (Windows) entry path: the same on every platform, and known
 * when bundling (main.ts reads `RIG_COMPILED` itself so the bundler can drop the Solid preload).
 */
export const COMPILED: boolean = typeof RIG_COMPILED !== "undefined" && RIG_COMPILED === true;

const main = () => fileURLToPath(new URL("../main.ts", import.meta.url));

/** From source the same Bun runs `src/main.ts` again; compiled, the binary is the whole command. */
export function selfCommand(
  compiled: boolean = COMPILED,
  execPath: string = process.execPath,
): { command: string; args: string[] } {
  return compiled ? { command: execPath, args: [] } : { command: execPath, args: [main()] };
}

/**
 * Rig's own arguments. Both forms of argv carry two entries first: from source the Bun path and
 * main.ts, compiled `bun` and the built-in entry (`/$bunfs/root/<name>`, `B:\~BUN\root\...`).
 */
export function userArgs(argv: string[] = process.argv): string[] {
  return argv.slice(2);
}

/** The folder the "Rig updated" watcher follows; a binary has no source to watch. */
export function sourceDir(compiled: boolean = COMPILED): string | undefined {
  return compiled ? undefined : dirname(main());
}
