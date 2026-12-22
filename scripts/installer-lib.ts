/** The Inno Setup command line, for installer.ts. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Target } from "./build-lib.ts";
import { innoSignCommand } from "./sign-win-lib.ts";

export function setupName(version: string, cpu: Target["cpu"], suffix: string): string {
  return `rig-setup-${version}-${cpu}${suffix}`;
}

/** Windows' file version takes numbers only: `1.2.3-beta.1` → `1.2.3`. */
export function numericVersion(version: string): string {
  const numbers = /^\d+\.\d+\.\d+/.exec(version)?.[0];
  if (!numbers) throw new Error(`package.json version "${version}" is not like 1.2.3.`);
  return numbers;
}

export function isccArgs(opts: {
  script: string;
  version: string;
  cpu: Target["cpu"];
  exe: string;
  /** OpenTUI's native package, for its licence files. */
  licenses: string;
  /** The npm packages' licences, one file. */
  npmLicenses: string;
  outDir: string;
  name: string;
  /** The signtool command; undefined for an unsigned installer. */
  sign?: string[];
}): string[] {
  return [
    "/Qp",
    `/DAppVersion=${opts.version}`,
    `/DNumericVersion=${numericVersion(opts.version)}`,
    // Inno's names: an x64 Windows alone, and Windows on ARM.
    `/DArch=${opts.cpu === "x64" ? "x64os" : opts.cpu}`,
    `/DRigExe=${opts.exe}`,
    `/DLicenseDir=${opts.licenses}`,
    `/DNpmLicenses=${opts.npmLicenses}`,
    `/O${opts.outDir}`,
    `/F${opts.name}`,
    ...(opts.sign ? ["/DSigned", `/Srigsign=${innoSignCommand(opts.sign)}`] : []),
    opts.script,
  ];
}

/** Inno Setup 6's compiler, installed for this user or for everyone, or RIG_ISCC. */
export function findIscc(env: Record<string, string | undefined>): string {
  if (env.RIG_ISCC) return env.RIG_ISCC;
  const found = [env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Programs"), env["ProgramFiles(x86)"]]
    .filter((dir): dir is string => Boolean(dir))
    .map((dir) => join(dir, "Inno Setup 6", "ISCC.exe"))
    .find((file) => existsSync(file));
  if (!found) {
    throw new Error(
      "Inno Setup 6 not found. Run `winget install JRSoftware.InnoSetup --scope user`, or set RIG_ISCC.",
    );
  }
  return found;
}
