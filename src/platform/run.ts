/** The commands Rig runs, as functions, so tests can pass a fake. */

/** Runs `git <args>`. */
export type GitRun = (args: string[]) => Promise<{ code: number; stdout: string }>;

export interface ClaudeResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** Runs `claude <args>`. */
export type ClaudeRun = (args: string[]) => Promise<ClaudeResult>;
