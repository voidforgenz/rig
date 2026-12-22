/**
 * Signing and notarizing the macOS binary, for build.ts and the smoke. Only two names come from the
 * environment: RIG_SIGN_IDENTITY (a codesign identity in the keychain) and RIG_NOTARY_PROFILE (a
 * notarytool keychain profile the developer stored with `xcrun notarytool store-credentials`). The
 * secrets stay in the keychain; nothing here reads or prints them.
 */
import { copyFileSync, existsSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import type { Target } from "./build-lib.ts";

export const IDENTITY_VAR = "RIG_SIGN_IDENTITY";
export const PROFILE_VAR = "RIG_NOTARY_PROFILE";

/** Runs one command to completion. */
export type Run = (cmd: string[]) => { exitCode: number; stdout: string; stderr: string };

export interface Signing {
  identity: string;
  profile?: string;
}

/** Unset (or empty) names: undefined. A profile without an identity throws. */
export function signingFromEnv(env: Record<string, string | undefined>): Signing | undefined {
  const identity = env[IDENTITY_VAR] || undefined;
  const profile = env[PROFILE_VAR] || undefined;
  if (!identity) {
    if (profile) {
      throw new Error(
        `${PROFILE_VAR} is set but ${IDENTITY_VAR} is not: notarizing needs a signed binary.`,
      );
    }
    return undefined;
  }
  return profile ? { identity, profile } : { identity };
}

export function unsignedNotice(file: string): string {
  return (
    `${basename(file)} is unsigned. To sign it set ${IDENTITY_VAR} to a codesign identity name; ` +
    `to notarize it too, also set ${PROFILE_VAR} to a notarytool keychain profile name.`
  );
}

/** Runs `cmd` and throws with its output when it exits non-zero. */
function must(run: Run, cmd: string[]): string {
  const out = run(cmd);
  if (out.exitCode !== 0) {
    throw new Error(
      `${cmd.slice(0, 2).join(" ")} failed (exit ${out.exitCode}): ${`${out.stderr}\n${out.stdout}`.trim()}`,
    );
  }
  return out.stdout;
}

/**
 * `codesign` with the hardened runtime (`--options runtime`) and a secure timestamp, both of which
 * notarization requires; `--force` replaces the ad-hoc signature Bun and the linker leave.
 */
function signArgs(identity: string, file: string, entitlements?: string): string[] {
  return [
    "codesign",
    "--force",
    "--sign",
    identity,
    "--options",
    "runtime",
    "--timestamp",
    ...(entitlements ? ["--entitlements", entitlements] : []),
    file,
  ];
}

const verifyArgs = (file: string) => ["codesign", "--verify", "--strict", "--verbose=2", file];

/**
 * Copies the target's OpenTUI package (its Bun entry and the native library) to `dir` and signs the
 * library copy with `identity`. The binary embeds that copy (buildConfig's `opentuiDir`): under the
 * hardened runtime, library validation only loads a library signed by the binary's own team.
 */
export function prepareSignedOpentui(
  target: Target,
  root: string,
  dir: string,
  identity: string,
  run: Run,
): void {
  const pkg = join(root, "node_modules", target.opentui);
  for (const name of ["index.bun.js", "libopentui.dylib"]) {
    copyFileSync(join(pkg, name), join(dir, name));
  }
  const lib = join(dir, "libopentui.dylib");
  must(run, signArgs(identity, lib));
  must(run, verifyArgs(lib));
}

export interface SignDeps {
  run: Run;
  log: (line: string) => void;
  /** The entitlements plist. */
  entitlements: string;
  /** An empty temp dir for the notarization zip. */
  workDir: string;
}

/**
 * The macOS binary's post-build step: a notice when unsigned; with an identity sign, verify and show
 * the entitlements; with a profile too, notarize. Any failure throws.
 */
export function signDarwin(
  file: string,
  env: Record<string, string | undefined>,
  deps: SignDeps,
): void {
  const signing = signingFromEnv(env);
  if (!signing) {
    deps.log(unsignedNotice(file));
    return;
  }
  const { run, log } = deps;
  log(`Signing ${basename(file)} as "${signing.identity}" (hardened runtime).`);
  must(run, signArgs(signing.identity, file, deps.entitlements));
  must(run, verifyArgs(file));
  log(
    `Signature verified. Entitlements:\n${must(run, ["codesign", "--display", "--entitlements", "-", file]).trim()}`,
  );
  if (signing.profile) notarize(file, signing.profile, deps);
}

/**
 * Runs a signing step (preparing the signed library, or signing and notarizing the output). When
 * signing was requested and the step throws, `outfile` is removed first: a binary under the final
 * name after a red signed build (ad-hoc, or signed but not notarized, or left by an earlier build)
 * would look finished. Unsigned builds keep today's behaviour.
 */
export function removeOutputOnFailure(
  outfile: string,
  signing: object | undefined,
  step: () => void,
  log: (line: string) => void,
): void {
  try {
    step();
  } catch (error) {
    removeUnfinished(outfile, signing, "signing was requested and failed", log);
    throw error;
  }
}

/**
 * The compile step of a signed build: when it throws or reports failure, `outfile` is removed first
 * (an older binary under the final name would look finished). Unsigned builds keep it. Returns the
 * build's result; a thrown error is rethrown.
 */
export async function removeOutputOnBuildFailure<T extends { success: boolean }>(
  outfile: string,
  signing: object | undefined,
  build: () => Promise<T>,
  log: (line: string) => void,
): Promise<T> {
  try {
    const result = await build();
    if (!result.success)
      removeUnfinished(outfile, signing, "the signed build failed to compile", log);
    return result;
  } catch (error) {
    removeUnfinished(outfile, signing, "the signed build failed to compile", log);
    throw error;
  }
}

function removeUnfinished(
  outfile: string,
  signing: object | undefined,
  because: string,
  log: (line: string) => void,
): void {
  if (signing && existsSync(outfile)) {
    rmSync(outfile, { force: true });
    log(`Removed ${basename(outfile)}: ${because}, so no unfinished binary is left.`);
  }
}

/**
 * notarytool takes a zip, dmg or pkg, not a bare Mach-O, so the binary goes in a zip (`ditto -c -k
 * --keepParent`). A bare executable cannot be stapled, so the ticket stays online only.
 */
function notarize(file: string, profile: string, { run, log, workDir }: SignDeps): void {
  const zip = join(workDir, `${basename(file)}.zip`);
  must(run, ["ditto", "-c", "-k", "--keepParent", file, zip]);
  log(`Submitting ${basename(zip)} for notarization with keychain profile "${profile}" (waits).`);
  // Whatever a wait that runs out prints, it is not Accepted, so the build fails.
  const out = run([
    ...["xcrun", "notarytool", "submit", zip, "--keychain-profile", profile],
    ...["--wait", "--timeout", "1h", "--output-format", "json"],
  ]);
  let result: { id?: string; status?: string } = {};
  try {
    result = JSON.parse(out.stdout);
  } catch {}
  const id = result.id ?? "(no id)";
  if (!result.status) {
    throw new Error(
      `notarytool submit gave no status (exit ${out.exitCode}): ${`${out.stderr}\n${out.stdout}`.trim()}`,
    );
  }
  if (result.status !== "Accepted") {
    throw new Error(
      `Notarization ${id}: ${result.status}. Details: xcrun notarytool log ${id} --keychain-profile ${profile}`,
    );
  }
  log(`Notarization ${id}: Accepted.`);
}
