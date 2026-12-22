import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bundleFilePath,
  bundleHash,
  ensureBundle,
  isEmbedded,
} from "../../../src/bundle/unpack.ts";
import { FAKE_CONTENT, fakeFiles, writeFakeSource } from "../../support/scripts/fake-bundle.ts";

const SCRIPT = join(import.meta.dir, "..", "..", "support", "scripts", "ensure-bundle.ts");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

let root: string;
let home: string;
let src: string;
let files: Record<string, string>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rig-unpack-"));
  home = join(root, "home");
  src = join(root, "src");
  writeFakeSource(src);
  files = fakeFiles(src);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const unpack = () => ensureBundle({ home, files, sourceDir: src, embedded: () => true });

function expectComplete(dir: string) {
  for (const [rel, text] of Object.entries(FAKE_CONTENT)) {
    expect(readFileSync(join(dir, ...rel.split("/")), "utf8"), rel).toBe(text);
  }
  expect(existsSync(join(dir, ".complete"))).toBe(true);
}

function age(path: string, ms: number) {
  const t = new Date(Date.now() - ms);
  utimesSync(path, t, t);
}

describe("isEmbedded", () => {
  test("bunfs and the win32 ~BUN root are embedded; a normal path is not", () => {
    expect(isEmbedded("/$bunfs/root/x")).toBe(true);
    expect(isEmbedded("B:\\~BUN\\root\\x")).toBe(true);
    expect(isEmbedded("C:\\~BUN\\root\\x")).toBe(true);
    expect(isEmbedded("B:/~BUN/root/x")).toBe(true);
    expect(isEmbedded("/Users/x/rig/bundled/rig-skills/skills/do/SKILL.md")).toBe(false);
    expect(isEmbedded("C:\\Users\\x\\SKILL.md")).toBe(false);
  });
});

describe("bundleHash", () => {
  test("is 12 hex chars, ignores key order, and changes with bytes or names", () => {
    const h = bundleHash(files);
    expect(h).toMatch(/^[0-9a-f]{12}$/);
    const reversed = Object.fromEntries(Object.entries(files).reverse());
    expect(bundleHash(reversed)).toBe(h);
    const renamed = { ...files, "skills/do/other.md": files["skills/do/SKILL.md"] as string };
    expect(bundleHash(renamed)).not.toBe(h);
    writeFileSync(files["skills/do/SKILL.md"] as string, "# changed\n");
    expect(bundleHash(files)).not.toBe(h);
  });
});

describe("bundleFilePath", () => {
  test("joins posix keys with the platform's separator", () => {
    expect(bundleFilePath("C:\\Users\\a\\.rig\\bundled\\abc", "skills/do/SKILL.md", "win32")).toBe(
      "C:\\Users\\a\\.rig\\bundled\\abc\\skills\\do\\SKILL.md",
    );
    expect(bundleFilePath("/h/.rig/bundled/abc", "skills/do/SKILL.md", "darwin")).toBe(
      "/h/.rig/bundled/abc/skills/do/SKILL.md",
    );
  });
});

describe("ensureBundle", () => {
  test("source mode returns sourceDir and creates nothing", () => {
    expect(ensureBundle({ home, files, sourceDir: src })).toBe(src);
    expect(existsSync(home)).toBe(false);
  });

  test("a compiled build whose files are not embedded throws instead of using sourceDir", () => {
    expect(() => ensureBundle({ home, files, sourceDir: src, compiled: true })).toThrow(
      /not embedded/,
    );
    expect(existsSync(home)).toBe(false);
  });

  test("a compiled build with embedded files unpacks", () => {
    expectComplete(
      ensureBundle({ home, files, sourceDir: src, compiled: true, embedded: () => true }),
    );
  });

  test("first run writes every file with the same bytes, then the marker", () => {
    const dir = unpack();
    expect(dir).toBe(join(home, "bundled", bundleHash(files)));
    expectComplete(dir);
    expect(readdirSync(join(home, "bundled"))).toEqual([bundleHash(files)]);
  });

  test("a second call returns the same folder without rewriting and touches the marker", () => {
    const dir = unpack();
    const skill = join(dir, "skills", "do", "SKILL.md");
    age(skill, DAY);
    age(join(dir, ".complete"), DAY);
    const before = statSync(skill).mtimeMs;
    expect(unpack()).toBe(dir);
    expect(statSync(skill).mtimeMs).toBe(before);
    expect(Date.now() - statSync(join(dir, ".complete")).mtimeMs).toBeLessThan(HOUR);
  });

  test("a target left without the marker is replaced", () => {
    const target = join(home, "bundled", bundleHash(files));
    mkdirSync(join(target, "skills"), { recursive: true });
    writeFileSync(join(target, "skills", "half.md"), "partial");
    expect(unpack()).toBe(target);
    expectComplete(target);
    expect(existsSync(join(target, "skills", "half.md"))).toBe(false);
    expect(readdirSync(join(home, "bundled"))).toEqual([bundleHash(files)]);
  });

  test("a target with the marker but a missing file is reinstalled", () => {
    const dir = unpack();
    rmSync(join(dir, "skills", "do", "SKILL.md"));
    expect(unpack()).toBe(dir);
    expectComplete(dir);
    expect(readdirSync(join(home, "bundled"))).toEqual([bundleHash(files)]);
  });

  test("a rename that fails twice with a busy file is retried", () => {
    let calls = 0;
    const rename = (from: string, to: string) => {
      calls++;
      if (calls <= 2) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      renameSync(from, to);
    };
    const dir = ensureBundle({ home, files, sourceDir: src, embedded: () => true, rename });
    expect(calls).toBe(3);
    expectComplete(dir);
    expect(readdirSync(join(home, "bundled"))).toEqual([bundleHash(files)]);
  });

  test("a rename that stays busy gives up after five tries", () => {
    let calls = 0;
    const rename = () => {
      calls++;
      throw Object.assign(new Error("busy"), { code: "EBUSY" });
    };
    expect(() =>
      ensureBundle({ home, files, sourceDir: src, embedded: () => true, rename }),
    ).toThrow("busy");
    expect(calls).toBe(5);
  });

  test("a leftover temp folder does not block the unpack", () => {
    const leftover = join(home, "bundled", ".tmp-1-abc");
    mkdirSync(join(leftover, "skills"), { recursive: true });
    writeFileSync(join(leftover, "skills", "half.md"), "partial");
    expectComplete(unpack());
  });

  test("prune removes an 8-day-old hash folder and a 2-hour-old temp, keeps 1-day-old ones", () => {
    const bundled = join(home, "bundled");
    const old = join(bundled, "aaaaaaaaaaaa");
    const recent = join(bundled, "bbbbbbbbbbbb");
    const noMarker = join(bundled, "cccccccccccc");
    const oldTmp = join(bundled, ".tmp-1-old");
    const freshTmp = join(bundled, ".tmp-2-fresh");
    const other = join(bundled, "not-a-hash");
    for (const d of [old, recent, noMarker, oldTmp, freshTmp, other]) {
      mkdirSync(d, { recursive: true });
    }
    writeFileSync(join(old, ".complete"), "");
    writeFileSync(join(recent, ".complete"), "");
    age(join(old, ".complete"), 8 * DAY);
    age(join(recent, ".complete"), DAY);
    age(noMarker, 8 * DAY);
    age(oldTmp, 2 * HOUR);
    age(other, 30 * DAY);
    const dir = unpack();
    expect(readdirSync(bundled).sort()).toEqual(
      [".tmp-2-fresh", "bbbbbbbbbbbb", "not-a-hash", bundleHash(files)].sort(),
    );
    expectComplete(dir);
  });

  test("prune keeps the current folder however old its marker", () => {
    const dir = unpack();
    age(join(dir, ".complete"), 30 * DAY);
    expect(unpack()).toBe(dir);
    expectComplete(dir);
  });

  test("processes unpacking at once all return the same complete folder", async () => {
    const run = () =>
      Bun.spawn([process.execPath, SCRIPT, home, src], { stdout: "pipe", stderr: "pipe" });
    const procs = [run(), run(), run()];
    const results = await Promise.all(
      procs.map(async (p) => ({
        code: await p.exited,
        out: (await new Response(p.stdout).text()).trim(),
        err: await new Response(p.stderr).text(),
      })),
    );
    const target = join(home, "bundled", bundleHash(files));
    for (const r of results) expect(r).toEqual({ code: 0, out: target, err: "" });
    expectComplete(target);
    expect(readdirSync(join(home, "bundled"))).toEqual([bundleHash(files)]);
  }, 20_000);
});
