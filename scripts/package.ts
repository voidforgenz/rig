#!/usr/bin/env bun
/**
 * Turns the built apps into the files of a GitHub release: `bun run package <out>` reads `dist/` and
 * writes each app, an archive of each with its licences, the Windows installers, update.json (what the
 * updater reads, unsigned: `bun run update:sign` signs it) and SHA256SUMS. It runs on a Mac or Linux, and fails when an app is missing: a release has all of them or none.
 */
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { LIST_FILE } from "../src/update/list.ts";
import { TARGETS } from "./build-lib.ts";
import { NPM_LICENSES, npmLicenses } from "./licenses-lib.ts";
import { downloadOf, isLicense, sumsText, updateListText } from "./package-lib.ts";

const root = join(import.meta.dir, "..");
const dist = join(root, "dist");
/** The runtime inside every app. A new Bun version needs its own copy of this file. */
const bunLicense = `bun-${Bun.version}.md`;
const opentui = join(root, "node_modules", "@opentui", `core-${process.platform}-${process.arch}`);

function run(cmd: string[], cwd: string): void {
  // COPYFILE_DISABLE: without it a Mac's tar adds `._` files of its own.
  const env = { ...process.env, COPYFILE_DISABLE: "1" };
  const out = Bun.spawnSync(cmd, { cwd, env, stdin: "ignore" });
  if (out.exitCode !== 0) throw new Error(`${cmd[0]} failed: ${out.stderr.toString().trim()}`);
}

async function main(out: string): Promise<void> {
  const downloads = TARGETS.map(downloadOf);
  const missing = downloads.filter((d) => !existsSync(join(dist, d.built))).map((d) => d.built);
  if (missing.length > 0) throw new Error(`Missing from dist/: ${missing.join(", ")}.`);
  if (existsSync(out) && readdirSync(out).length > 0) throw new Error(`${out} is not empty.`);
  mkdirSync(out, { recursive: true });
  const licenses = readdirSync(opentui).filter(isLicense);
  if (licenses.length === 0) throw new Error(`No licences in ${opentui}.`);
  const npm = await npmLicenses(root);

  const tmp = mkdtempSync(join(tmpdir(), "rig-package-"));
  try {
    for (const d of downloads) {
      copyFileSync(join(dist, d.built), join(out, d.app));
      chmodSync(join(out, d.app), 0o755);
      const name = d.archive.replace(/\.(zip|tar\.gz)$/, "");
      const folder = join(tmp, name);
      const licenseDir = join(folder, "licenses", "opentui");
      mkdirSync(licenseDir, { recursive: true });
      copyFileSync(join(out, d.app), join(folder, d.inside));
      chmodSync(join(folder, d.inside), 0o755);
      for (const file of ["LICENSE", "NOTICE"]) copyFileSync(join(root, file), join(folder, file));
      for (const file of licenses) copyFileSync(join(opentui, file), join(licenseDir, file));
      writeFileSync(join(folder, "licenses", NPM_LICENSES), npm);
      copyFileSync(
        join(root, "packaging", "licenses", bunLicense),
        join(folder, "licenses", bunLicense),
      );
      const archive = join(out, d.archive);
      run(
        d.archive.endsWith(".zip")
          ? ["zip", "-q", "-r", "-X", archive, name]
          : ["tar", "-czf", archive, name],
        tmp,
      );
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  for (const file of readdirSync(dist).filter((f) => /^rig-setup-.*\.exe$/.test(f))) {
    copyFileSync(join(dist, file), join(out, file));
  }
  const sha256 = (file: string) =>
    createHash("sha256")
      .update(readFileSync(join(out, file)))
      .digest("hex");
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const apps = TARGETS.map((target) => {
    const { app, archive } = downloadOf(target);
    const { size } = statSync(join(out, archive));
    return { target, archive, sha256: sha256(archive), size, app: sha256(app) };
  });
  writeFileSync(join(out, LIST_FILE), updateListText(version, apps));
  const sums = readdirSync(out).map((file) => ({ file, sha256: sha256(file) }));
  const text = sumsText(sums);
  writeFileSync(join(out, "SHA256SUMS"), text);
  process.stdout.write(text);
}

const [out, ...extra] = process.argv.slice(2);
if (!out || extra.length > 0) {
  console.error("Usage: bun run package <empty output folder>");
  process.exit(1);
}
try {
  await main(resolve(out));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
