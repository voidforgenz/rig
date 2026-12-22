import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TARGETS } from "../../../scripts/build-lib.ts";
import { downloadOf, sumsText, updateListText } from "../../../scripts/package-lib.ts";
import {
  checkRelease,
  keyStore,
  newPrivateKey,
  publicHalf,
  type RunWith,
  signRelease,
  withPublicKey,
} from "../../../scripts/update-lib.ts";
import { readUpdateList } from "../../../src/update/list.ts";
import { sha256 } from "../../support/update.ts";

/** A release's files, as package.ts writes them, with stand-in contents. */
function release(change: (files: Record<string, string>) => void = () => {}, version = "1.2.0") {
  const files: Record<string, string> = {};
  const apps = TARGETS.map((target) => {
    const d = downloadOf(target);
    files[d.app] = `app ${target.name}`;
    files[d.archive] = `archive of app ${target.name}`;
    return {
      target,
      archive: d.archive,
      sha256: sha256(files[d.archive] ?? ""),
      size: files[d.archive]?.length ?? 0,
      app: sha256(files[d.app] ?? ""),
    };
  });
  files["update.json"] = updateListText(version, apps);
  files.SHA256SUMS = sumsText(
    Object.entries(files).map(([file, text]) => ({ file, sha256: sha256(text) })),
  );
  change(files);
  const dir = mkdtempSync(join(tmpdir(), "rig-sign-test-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  const out = join(dir, "..", `${dir.split("/").at(-1)}-out`);
  mkdirSync(out);
  /** "Unpacks" the stand-in archives. */
  const unpack = (archive: string, inside: string) => {
    const app = join(out, inside.replaceAll("/", "-"));
    writeFileSync(app, readFileSync(archive, "utf8").replace("archive of ", ""));
    return app;
  };
  return { dir, unpack };
}

const check = (change?: (files: Record<string, string>) => void, tag = "v1.2.0") => {
  const { dir, unpack } = release(change);
  return checkRelease(dir, tag, unpack);
};

test("a good release is checked, signed, and accepted by a Rig on every system", () => {
  const key = newPrivateKey();
  const checked = check();
  expect(checked.files.map((f) => f.system)).toEqual([
    "darwin-arm64",
    "win32-x64",
    "win32-arm64",
    "linux-x64",
    "linux-arm64",
  ]);
  const signature = signRelease(checked, key, publicHalf(key));
  for (const { system, app } of checked.files) {
    const list = readUpdateList({
      text: checked.text,
      signature,
      publicKey: publicHalf(key),
      current: "1.1.0",
      system,
    });
    expect(list).toMatchObject({ ok: true, version: "1.2.0", file: { app } });
  }
});

describe("not signed", () => {
  test("a file changed after it was packaged", () => {
    const change = (f: Record<string, string>) => {
      f["rig-linux-x64.tar.gz"] += "!";
    };
    expect(() => check(change)).toThrow("rig-linux-x64.tar.gz doesn't match SHA256SUMS");
  });

  test("a list for another version", () => {
    expect(() => check(undefined, "v1.3.0")).toThrow("The list is for 1.2.0, not v1.3.0");
  });

  /** Keeps SHA256SUMS right, so only the list disagrees. */
  const listed = (edit: (list: { files: Record<string, Record<string, unknown>> }) => void) => () =>
    check((f) => {
      const list = JSON.parse(f["update.json"] ?? "");
      edit(list);
      const before = sha256(f["update.json"] ?? "");
      f["update.json"] = JSON.stringify(list);
      f.SHA256SUMS = (f.SHA256SUMS ?? "").replace(before, sha256(f["update.json"]));
    });

  test("a list that disagrees with the files", () => {
    const linux = "linux-x64";
    const set = (more: object) =>
      listed((l) => {
        l.files[linux] = { ...l.files[linux], ...more };
      });
    expect(set({ sha256: "a".repeat(64) })).toThrow("hash of rig-linux-x64.tar.gz is wrong");
    expect(set({ size: 1 })).toThrow("size of rig-linux-x64.tar.gz is wrong");
    expect(set({ app: "a".repeat(64) })).toThrow("isn't the one in the list");
    expect(set({ archive: "other.zip" })).toThrow("no rig-linux-x64.tar.gz for linux-x64");
    expect(
      listed((l) => {
        delete l.files[linux];
      }),
    ).toThrow("no rig-linux-x64.tar.gz");
    expect(
      listed((l) => {
        l.files["plan9-x64"] = {};
      }),
    ).toThrow("names more systems");
  });

  test("with a key that isn't the one Rig was built with", () => {
    const other = publicHalf(newPrivateKey());
    expect(() => signRelease(check(), newPrivateKey(), other)).toThrow(
      "Rig would refuse this list",
    );
  });
});

describe("the key", () => {
  test("goes to the Keychain through stdin, readable by no program without asking", () => {
    const calls: Array<{ cmd: string[]; stdin?: string | undefined }> = [];
    let stored = false;
    const run: RunWith = (cmd, stdin) => {
      calls.push({ cmd, stdin });
      if (cmd.includes("-i")) stored = true;
      return { exitCode: stored ? 0 : 44, stdout: "", stderr: "" };
    };
    const key = newPrivateKey();
    const store = keyStore(run);
    expect(store.exists()).toBe(false);
    store.add(key);
    expect(calls.some((c) => c.cmd.join(" ").includes(key))).toBe(false);
    expect(calls.find((c) => c.stdin)?.stdin).toContain(`-T "" -w "${key}"`);
    expect(() => store.add('x" -A')).toThrow("isn't a key");
    expect(() => store.add(key)).toThrow("already has an update key");
    expect(() => keyStore(() => ({ exitCode: 1, stdout: "", stderr: "" })).add(key)).toThrow(
      "didn't take the key",
    );
  });

  test("anything but an ed25519 private key is refused", () => {
    for (const bad of ["", "abc", Buffer.from("junk").toString("base64")]) {
      expect(() => publicHalf(bad)).toThrow("isn't Rig's update key");
    }
  });

  test("the public half is written into the real source file", () => {
    const file = join(import.meta.dir, "../../../src/update/key.ts");
    const publicKey = publicHalf(newPrivateKey());
    const text = withPublicKey(readFileSync(file, "utf8"), publicKey);
    expect(text).toContain(`export const UPDATE_KEY = "${publicKey}";`);
    expect(() => withPublicKey("nothing", publicKey)).toThrow("No UPDATE_KEY");
  });
});
