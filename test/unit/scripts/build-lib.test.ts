import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildConfig,
  installArgs,
  parseTargets,
  TARGETS,
  withoutBunLeftovers,
} from "../../../scripts/build-lib.ts";

describe("parseTargets", () => {
  test("no argument builds every target", () => {
    expect(parseTargets([]).map((t) => t.name)).toEqual([
      "darwin-arm64",
      "windows-x64",
      "windows-arm64",
      "linux-x64",
      "linux-arm64",
    ]);
  });

  test("one name builds that target alone", () => {
    expect(parseTargets(["windows-x64"]).map((t) => t.name)).toEqual(["windows-x64"]);
    expect(parseTargets(["darwin-arm64"]).map((t) => t.name)).toEqual(["darwin-arm64"]);
    expect(parseTargets(["windows-arm64"]).map((t) => t.name)).toEqual(["windows-arm64"]);
  });

  test("an unknown name fails and lists the known ones", () => {
    expect(() => parseTargets(["linux-x86"])).toThrow(
      'Unknown target "linux-x86". Targets: darwin-arm64, windows-x64, windows-arm64, linux-x64, linux-arm64',
    );
  });
});

describe("TARGETS", () => {
  test("each names its Bun target, output file and OpenTUI native package", () => {
    expect(TARGETS).toEqual([
      {
        name: "darwin-arm64",
        bun: "bun-darwin-arm64",
        file: "rig-darwin-arm64",
        os: "darwin",
        cpu: "arm64",
        opentui: "@opentui/core-darwin-arm64",
      },
      {
        name: "windows-x64",
        bun: "bun-windows-x64",
        file: "rig-windows-x64.exe",
        os: "win32",
        cpu: "x64",
        opentui: "@opentui/core-win32-x64",
      },
      {
        name: "windows-arm64",
        bun: "bun-windows-arm64",
        file: "rig-windows-arm64.exe",
        os: "win32",
        cpu: "arm64",
        opentui: "@opentui/core-win32-arm64",
      },
      {
        name: "linux-x64",
        bun: "bun-linux-x64",
        file: "rig-linux-x64",
        os: "linux",
        cpu: "x64",
        opentui: "@opentui/core-linux-x64",
      },
      {
        name: "linux-arm64",
        bun: "bun-linux-arm64",
        file: "rig-linux-arm64",
        os: "linux",
        cpu: "arm64",
        opentui: "@opentui/core-linux-arm64",
      },
    ]);
  });
});

describe("installArgs", () => {
  test("one platform's optional packages, lockfile frozen", () => {
    const [windows] = parseTargets(["windows-x64"]);
    if (!windows) throw new Error("no windows target");
    expect(installArgs(windows)).toEqual([
      "install",
      "--frozen-lockfile",
      "--os=win32",
      "--cpu=x64",
    ]);
  });
});

describe("withoutBunLeftovers", () => {
  const dir = () => mkdtempSync(join(tmpdir(), "rig-leftovers-"));

  test("removes the .bun-build files the run left, keeps everything that was there before", async () => {
    const d = dir();
    writeFileSync(join(d, ".old-00000000.bun-build"), "");
    writeFileSync(join(d, "keep.txt"), "");
    const out = await withoutBunLeftovers(d, async () => {
      writeFileSync(join(d, ".new-00000000.bun-build"), "");
      writeFileSync(join(d, "made.txt"), "");
      return 7;
    });
    expect(out).toBe(7);
    expect(readdirSync(d).sort()).toEqual([".old-00000000.bun-build", "keep.txt", "made.txt"]);
  });

  test("cleans up when the run throws, and rethrows", async () => {
    const d = dir();
    const run = withoutBunLeftovers(d, async () => {
      writeFileSync(join(d, ".x-00000000.bun-build"), "");
      throw new Error("build failed");
    });
    await expect(run).rejects.toThrow("build failed");
    expect(existsSync(join(d, ".x-00000000.bun-build"))).toBe(false);
  });
});

describe("buildConfig", () => {
  const [darwin] = parseTargets(["darwin-arm64"]);
  if (!darwin) throw new Error("no darwin target");

  test("compiles main.ts for the target into dist, marked as compiled", () => {
    const config = buildConfig(darwin, "/repo/code");
    expect(config.entrypoints).toEqual([join("/repo/code", "src", "main.ts")]);
    expect(config.define).toEqual({ RIG_COMPILED: "true", RIG_UPDATE_TEST: "undefined" });
    expect(config.compile).toMatchObject({
      target: "bun-darwin-arm64",
      outfile: join("/repo/code", "dist", "rig-darwin-arm64"),
    });
  });

  test("the commit being built is written into the binary", () => {
    const commit = { hash: "a1b2c3d", date: "2026-12-22" };
    expect(buildConfig(darwin, "/repo/code", { commit }).define).toEqual({
      RIG_COMPILED: "true",
      RIG_UPDATE_TEST: "undefined",
      RIG_COMMIT: JSON.stringify(commit),
    });
  });

  test("a Linux build is glibc only, so OpenTUI's musl package need not be installed", () => {
    for (const target of parseTargets(["linux-x64", "linux-arm64"])) {
      expect(buildConfig(target, "/repo/code").define).toEqual({
        RIG_COMPILED: "true",
        RIG_UPDATE_TEST: "undefined",
        "process.env.OPENTUI_LIBC": '"glibc"',
      });
    }
  });

  test("the binary ignores the bunfig.toml and .env of the folder it runs in", () => {
    expect(buildConfig(darwin, "/repo/code").compile).toMatchObject({
      autoloadBunfig: false,
      autoloadDotenv: false,
    });
  });

  test("the Solid transform is applied at build time", () => {
    expect(buildConfig(darwin, "/repo/code").plugins?.map((p) => p.name)).toContain(
      "bun-plugin-solid",
    );
  });

  test("another entry and output can be given (the smoke's grammar probe)", () => {
    const config = buildConfig(darwin, "/repo/code", {
      entry: "/tmp/probe.ts",
      outfile: "/tmp/probe",
    });
    expect(config.entrypoints).toEqual(["/tmp/probe.ts"]);
    expect(config.compile).toMatchObject({ outfile: "/tmp/probe" });
  });

  test("without an OpenTUI dir the package resolves as installed", () => {
    expect(buildConfig(darwin, "/repo/code").plugins?.map((p) => p.name)).toEqual([
      "bun-plugin-solid",
    ]);
  });

  test("an OpenTUI dir makes the target's native package resolve to the copy there", () => {
    const plugin = buildConfig(darwin, "/repo/code", { opentuiDir: "/tmp/signed" }).plugins?.find(
      (p) => p.name === "rig-signed-opentui",
    );
    if (!plugin) throw new Error("no rig-signed-opentui plugin");
    const hooks: Array<{ filter: RegExp; cb: () => unknown }> = [];
    plugin.setup({
      onResolve: (opts: { filter: RegExp }, cb: () => unknown) => hooks.push({ ...opts, cb }),
    } as unknown as Bun.PluginBuilder);
    const [hook] = hooks;
    if (!hook) throw new Error("no onResolve hook");
    expect(hook.filter.test("@opentui/core-darwin-arm64")).toBe(true);
    expect(hook.filter.test("@opentui/core-darwin-arm64x")).toBe(false);
    expect(hook.filter.test("@opentui/core")).toBe(false);
    expect(hook.cb()).toEqual({ path: join("/tmp/signed", "index.bun.js") });
  });
});
