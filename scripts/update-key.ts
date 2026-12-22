#!/usr/bin/env bun
/**
 * Rig's update key (docs/building.md, "Sign the update").
 *
 * - `bun run update:key` makes it, once: the private half goes in this Mac's Keychain, the public half
 *   in src/update/key.ts. It never replaces a key.
 * - `--backup` copies the private half to the clipboard, for a password manager.
 * - `--restore` puts the private half on the clipboard back in the Keychain, on a new Mac.
 * - `--check` fails when the source has no public key. The release workflow runs it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { UPDATE_KEY } from "../src/update/key.ts";
import { keyStore, newPrivateKey, publicHalf, runWith, withPublicKey } from "./update-lib.ts";

const KEY_FILE = join(import.meta.dir, "..", "src", "update", "key.ts");

function must(cmd: string[], stdin?: string): string {
  const out = runWith(cmd, stdin);
  if (out.exitCode !== 0) throw new Error(`${cmd[0]} failed: ${out.stderr.trim()}`);
  return out.stdout;
}

function main(option: string | undefined): void {
  if (option === "--check") {
    if (!UPDATE_KEY) {
      throw new Error(
        "src/update/key.ts has no public key, so this Rig could never be updated. Run `bun run update:key` and commit the file.",
      );
    }
    console.log("src/update/key.ts has a public key.");
    return;
  }
  if (process.platform !== "darwin") throw new Error("The update key is kept in a Mac's Keychain.");
  const store = keyStore();
  if (option === "--backup") {
    must(["/usr/bin/pbcopy"], store.read());
    console.log("The private key is on the clipboard. Paste it into your password manager,");
    console.log("then copy something else. Anyone with it can publish an update to every Rig.");
    return;
  }
  if (option !== undefined && option !== "--restore") {
    throw new Error("Usage: bun run update:key [--backup | --restore | --check]");
  }
  if (store.exists())
    throw new Error("The Keychain already has an update key. It is not replaced.");
  if (option === "--restore") {
    const key = must(["/usr/bin/pbpaste"]).trim();
    if (publicHalf(key) !== UPDATE_KEY) {
      throw new Error("The key on the clipboard isn't the one in src/update/key.ts.");
    }
    store.add(key);
    must(["/usr/bin/pbcopy"], "");
    console.log("The key is back in the Keychain, and off the clipboard.");
    return;
  }
  // Every Rig out there trusts only the key it was built with.
  if (UPDATE_KEY) throw new Error("src/update/key.ts already has a key. Use --restore instead.");
  const key = newPrivateKey();
  store.add(key);
  const publicKey = publicHalf(key);
  writeFileSync(KEY_FILE, withPublicKey(readFileSync(KEY_FILE, "utf8"), publicKey));
  console.log(`Public key, now in src/update/key.ts: ${publicKey}`);
  console.log('The private key is in your Keychain as "Rig update key".');
  console.log("Next: `bun run update:key --backup`, then commit src/update/key.ts.");
}

try {
  const [option, ...extra] = process.argv.slice(2);
  main(extra.length > 0 ? "" : option);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
