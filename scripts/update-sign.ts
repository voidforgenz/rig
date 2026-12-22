#!/usr/bin/env bun
/**
 * Offers a published release to every installed Rig: `bun run update:sign [v1.2.3]`, by default this
 * checkout's version. It downloads the release, checks its files against each other and the Mac app
 * against Apple, shows what it found, and asks. On `y` it signs update.json with the key in the
 * Keychain and uploads the signature. No Rig is offered the version before that.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { VERSION } from "../src/platform/version.ts";
import { UPDATE_KEY } from "../src/update/key.ts";
import { SIGNATURE_FILE } from "../src/update/list.ts";
import { checkRelease, keyStore, runWith, signRelease } from "./update-lib.ts";

const REPO = "voidforgenz/rig";
/** Signed with a Developer ID certificate that Apple issued. */
const DEVELOPER_ID =
  "=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists";

function must(cmd: string[]): string {
  const out = runWith(cmd);
  if (out.exitCode !== 0) {
    throw new Error(`${cmd.slice(0, 3).join(" ")} failed: ${`${out.stderr}${out.stdout}`.trim()}`);
  }
  return `${out.stdout}${out.stderr}`;
}

/** Who signed the Mac app. Throws unless Apple issued the certificate and notarized the app. */
function macSigner(app: string): string {
  must(["/usr/bin/codesign", "--verify", "--strict", "-R", DEVELOPER_ID, app]);
  must(["/usr/bin/codesign", "--verify", "--strict", "--check-notarization", "-R=notarized", app]);
  const shown = must(["/usr/bin/codesign", "--display", "--verbose=2", app]);
  return /^Authority=(.+)$/m.exec(shown)?.[1] ?? "unknown";
}

function main(tag: string): void {
  if (process.platform !== "darwin") throw new Error("Signing needs the Mac that holds the key.");
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error("Usage: bun run update:sign [v1.2.3]");
  if (!UPDATE_KEY)
    throw new Error("src/update/key.ts has no public key: bun run update:key first.");
  const tmp = mkdtempSync(join(tmpdir(), "rig-sign-"));
  try {
    const files = join(tmp, "files");
    mkdirSync(files);
    console.log(`Downloading ${tag}...`);
    must(["gh", "release", "download", tag, "--repo", REPO, "--dir", files]);
    let mac = "";
    const release = checkRelease(files, tag, (archive, inside) => {
      const to = join(tmp, basename(archive).replace(/\W/g, "-"));
      mkdirSync(to);
      must(["/usr/bin/tar", "-xf", archive, "-C", to, inside]);
      const app = join(to, inside);
      if (archive.includes("macos")) mac = macSigner(app);
      return app;
    });
    console.log(`\nRig ${release.version}`);
    for (const f of release.files) {
      console.log(`  ${f.system.padEnd(13)} ${f.archive}  ${(f.size / 1e6).toFixed(1)} MB`);
      console.log(`  ${"".padEnd(13)} ${f.sha256}`);
    }
    console.log(`\nEvery file matches SHA256SUMS. The Mac app is notarized, signed by ${mac}.`);
    if (prompt("Offer it to every installed Rig? Type y:") !== "y") {
      console.log("Nothing was signed.");
      return;
    }
    const signature = join(tmp, SIGNATURE_FILE);
    writeFileSync(signature, signRelease(release, keyStore().read(), UPDATE_KEY));
    must(["gh", "release", "upload", tag, signature, "--repo", REPO, "--clobber"]);
    console.log(`Signed. Every Rig finds ${release.version} within a day, or with /update.`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

try {
  const [tag, ...extra] = process.argv.slice(2);
  main(extra.length > 0 ? "" : (tag ?? `v${VERSION}`));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
