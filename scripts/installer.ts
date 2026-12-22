#!/usr/bin/env bun
/**
 * Builds a Windows installer into `dist/`, on Windows: `bun run installer` for x64,
 * `bun run installer windows-arm64` for ARM. It builds that rig.exe, then packs it with Inno Setup
 * (packaging/rig.iss). With signing set up (sign-win-lib.ts) the DLL, rig.exe, the uninstaller and
 * the installer are all signed; without it the file is named `-unsigned`. `--require-signed` fails
 * instead, for releases.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import { parseTargets } from "./build-lib.ts";
import { findIscc, isccArgs, setupName } from "./installer-lib.ts";
import { NPM_LICENSES, npmLicenses } from "./licenses-lib.ts";
import type { Run } from "./sign-lib.ts";
import { signingSuffix, winSigner, winSigningFromEnv } from "./sign-win-lib.ts";

const root = join(import.meta.dir, "..");

const run: Run = (cmd) => {
  const out = Bun.spawnSync(cmd, { stdin: "ignore" });
  return {
    exitCode: out.exitCode ?? 1,
    stdout: out.stdout.toString(),
    stderr: out.stderr.toString(),
  };
};

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const names = args.filter((arg) => arg !== "--require-signed");
  const [target, ...others] = parseTargets(names.length > 0 ? names : ["windows-x64"]);
  if (target?.os !== "win32" || others.length > 0) {
    throw new Error("Usage: bun run installer [windows-x64|windows-arm64] [--require-signed]");
  }
  if (process.platform !== "win32") throw new Error("The installer can only be built on Windows.");
  const signing = winSigningFromEnv(process.env);
  if (args.includes("--require-signed") && signingSuffix(signing) !== "") {
    throw new Error("--require-signed: no trusted signing is set up (see docs/building.md).");
  }
  const iscc = findIscc(process.env);
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

  const name = setupName(version, target.cpu, signingSuffix(signing));
  const setup = join(root, "dist", `${name}.exe`);
  const checksum = `${setup}.sha256`;
  // An older one under the same name must not outlive a failed build.
  for (const file of [setup, checksum]) rmSync(file, { force: true });

  const build = Bun.spawnSync([process.execPath, join(import.meta.dir, "build.ts"), target.name], {
    cwd: root,
    stdio: ["inherit", "inherit", "inherit"],
  });
  if (build.exitCode !== 0) throw new Error("The rig.exe build failed.");

  const workDir = mkdtempSync(join(tmpdir(), "rig-installer-"));
  try {
    const signer =
      signing &&
      (await winSigner(signing, {
        env: process.env,
        cache: join(root, "node_modules", ".cache", "rig"),
        workDir,
        run,
        log: console.log,
      }));
    const npm = join(workDir, NPM_LICENSES);
    writeFileSync(npm, await npmLicenses(root));
    const packed = run([
      iscc,
      ...isccArgs({
        script: join(root, "packaging", "rig.iss"),
        version,
        cpu: target.cpu,
        exe: join(root, "dist", target.file),
        licenses: join(root, "node_modules", target.opentui),
        npmLicenses: npm,
        outDir: join(root, "dist"),
        name,
        sign: signer?.command,
      }),
    ]);
    if (packed.exitCode !== 0 || !existsSync(setup)) {
      throw new Error(`Inno Setup failed:\n${`${packed.stderr}\n${packed.stdout}`.trim()}`);
    }
    signer?.verify(setup);
  } catch (error) {
    rmSync(setup, { force: true });
    throw error;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  const bytes = readFileSync(setup);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(checksum, `${sha256}  ${basename(setup)}\n`);
  const mb = (bytes.length / 1024 / 1024).toFixed(1);
  console.log(`${relative(root, setup)}  ${mb} MB  sha256 ${sha256}`);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
