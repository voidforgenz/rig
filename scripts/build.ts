#!/usr/bin/env bun
/**
 * Builds Rig as one executable per target into `dist/`: `bun run build` for all of them,
 * `bun run build darwin-arm64` for one. Targets and options are in build-lib.ts.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { gitRunner } from "../src/git/status.ts";
import { readCommit } from "../src/platform/build-info.ts";
import {
  buildConfig,
  installArgs,
  parseTargets,
  type Target,
  withoutBunLeftovers,
} from "./build-lib.ts";
import { numericVersion } from "./installer-lib.ts";
import {
  prepareSignedOpentui,
  type Run,
  removeOutputOnBuildFailure,
  removeOutputOnFailure,
  signDarwin,
  signingFromEnv,
} from "./sign-lib.ts";
import {
  prepareSignedOpentuiDll,
  type WinSigner,
  winSigner,
  winSigningFromEnv,
} from "./sign-win-lib.ts";

const root = join(import.meta.dir, "..");
const targets = parseTargets(process.argv.slice(2));
let signing: ReturnType<typeof signingFromEnv>;
let winSigning: ReturnType<typeof winSigningFromEnv>;
try {
  signing = signingFromEnv(process.env);
  winSigning = winSigningFromEnv(process.env);
  if (winSigning && process.platform !== "win32" && targets.some((t) => t.os === "win32")) {
    throw new Error("The Windows binary can only be signed on Windows: unset RIG_WIN_SIGN_*.");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
const installed = (pkg: string) => existsSync(join(root, "node_modules", pkg));
const hostOpentui = `@opentui/core-${process.platform}-${process.arch}`;

// OpenTUI's native library comes from the target's own package, which `bun install` only fetches
// for this machine.
for (const target of targets.filter((t) => !installed(t.opentui))) {
  console.log(
    `Installing the ${target.os}-${target.cpu} optional packages (${target.opentui} is missing, ` +
      `the ${target.name} build embeds it); bun.lock is frozen.`,
  );
  const install = Bun.spawnSync([process.execPath, ...installArgs(target)], {
    cwd: root,
    stdio: ["inherit", "inherit", "inherit"],
  });
  if (install.exitCode !== 0) process.exit(install.exitCode ?? 1);
  if (!installed(target.opentui) || !installed(hostOpentui)) {
    console.error(`After the install ${target.opentui} or ${hostOpentui} is missing.`);
    console.error("Run `bun install --frozen-lockfile` to restore this machine's packages.");
    process.exit(1);
  }
}

const run: Run = (cmd) => {
  const out = Bun.spawnSync(cmd, { stdin: "ignore" });
  return {
    exitCode: out.exitCode ?? 1,
    stdout: out.stdout.toString(),
    stderr: out.stderr.toString(),
  };
};
/** Temp dirs for the signed OpenTUI copy and the notarization zip, removed on exit. */
const tmp = mkdtempSync(join(tmpdir(), "rig-build-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
/** The output of a signed build still in progress: removed when the build is interrupted. */
let unfinished: string | undefined;
for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const) {
  process.on(signal, () => {
    if (unfinished && existsSync(unfinished)) {
      rmSync(unfinished, { force: true });
      console.error(`Removed ${relative(root, unfinished)}: the signed build was interrupted.`);
    }
    process.exit(code);
  });
}

let signer: WinSigner | undefined;
if (winSigning && targets.some((t) => t.os === "win32")) {
  try {
    const cache = join(root, "node_modules", ".cache", "rig");
    signer = await winSigner(winSigning, {
      env: process.env,
      cache,
      workDir: tmp,
      run,
      log: console.log,
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

/** Windows file properties (Explorer, SmartScreen, Task Manager). */
function windowsProperties(target: Target) {
  if (target.os !== "win32" || process.platform !== "win32") return undefined;
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  return {
    title: "Rig",
    description: "Rig",
    publisher: "Voidforge Limited",
    version: `${numericVersion(version)}.0`,
  };
}

/** Reports a failed signing step (the output is already removed) and exits 1. */
function signingFailed(target: Target, error: unknown): never {
  console.error(`${target.name}: signing failed`);
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

/** Per-target step after the binary is written: it is signed, or a notice printed. */
function afterBuild(target: Target, outfile: string): void {
  if (target.os === "win32") {
    if (signer) signer.sign(outfile);
    else console.log(`${target.file} is unsigned. To sign it see docs/building.md.`);
    return;
  }
  if (target.os === "linux") return; // Linux has no signing step
  const workDir = mkdtempSync(join(tmp, "notarize-"));
  // allow-jit only (Bun's docs list five keys): the signed binary passes the full smoke test with it.
  const entitlements = join(root, "packaging", "entitlements.plist");
  signDarwin(outfile, process.env, { run, log: console.log, entitlements, workDir });
}

const commit = await readCommit(gitRunner(root));
for (const target of targets) {
  const outfile = buildConfig(target, root).compile.outfile ?? "";
  const signed = target.os === "darwin" ? signing : signer && winSigning;
  let opentuiDir: string | undefined;
  if (signed) {
    unfinished = outfile;
    opentuiDir = mkdtempSync(join(tmp, "opentui-"));
    const dir = opentuiDir;
    try {
      removeOutputOnFailure(
        outfile,
        signed,
        () => {
          if (signer && target.os === "win32") prepareSignedOpentuiDll(target, root, dir, signer);
          else if (signing) prepareSignedOpentui(target, root, dir, signing.identity, run);
        },
        console.error,
      );
    } catch (error) {
      signingFailed(target, error);
    }
  }
  const config = buildConfig(target, root, {
    opentuiDir,
    windows: windowsProperties(target),
    commit,
  });
  let result: Bun.BuildOutput;
  try {
    result = await removeOutputOnBuildFailure(
      outfile,
      signed,
      () => withoutBunLeftovers(process.cwd(), () => Bun.build(config)),
      console.error,
    );
  } catch (error) {
    console.error(`${target.name}: build failed`);
    console.error(error);
    process.exit(1);
  }
  if (!result.success) {
    console.error(`${target.name}: build failed`);
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
  try {
    removeOutputOnFailure(outfile, signed, () => afterBuild(target, outfile), console.error);
  } catch (error) {
    signingFailed(target, error);
  }
  unfinished = undefined;
  const mb = (statSync(outfile).size / 1024 / 1024).toFixed(1);
  console.log(`${relative(root, outfile)}  ${mb} MB`);
}
