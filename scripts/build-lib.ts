/** The compiled binary's targets and its `Bun.build` options, shared by build.ts and the smoke. */
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createSolidTransformPlugin } from "@opentui/solid/bun-plugin";
import type { BuildCommit } from "../src/platform/build-info.ts";

export interface Target {
  /** What `bun run build <name>` takes. */
  name: string;
  bun: Bun.Build.CompileTarget;
  /** The output file in `dist/`. */
  file: string;
  /** The platform as npm's `os` / `cpu` fields name it, for `bun install --os --cpu`. */
  os: NodeJS.Platform;
  cpu: NodeJS.Architecture;
  /** OpenTUI's native library for the target, which must be installed to be embedded. */
  opentui: string;
}

/** Linux needs glibc: Alpine and other musl systems have no build. */
export const TARGETS: Target[] = [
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
];

/**
 * `bun install` for one target's optional packages (OpenTUI's native library, and every other
 * per-platform optional, the SDK's Claude Code binary included). Bun's docs: the flags install "for
 * the specified platform instead of the current system", and repeated flags combine every `--os`
 * with every `--cpu`, so one platform per install is the narrowest form. Bun 1.4.4 keeps the
 * packages already installed for this machine (checked; not documented).
 */
export function installArgs(target: Target): string[] {
  return ["install", "--frozen-lockfile", `--os=${target.os}`, `--cpu=${target.cpu}`];
}

/**
 * Runs a compile and then removes the `.<hex>-00000000.bun-build` files it left in `dir`: Bun 1.4.4
 * leaves a copy of its runtime in the working directory after a darwin compile. Only files that
 * were not there before are removed, also when the compile throws.
 */
export async function withoutBunLeftovers<T>(dir: string, run: () => Promise<T>): Promise<T> {
  const leftovers = () => readdirSync(dir).filter((name) => name.endsWith(".bun-build"));
  const before = new Set(leftovers());
  try {
    return await run();
  } finally {
    for (const name of leftovers()) {
      if (!before.has(name)) rmSync(join(dir, name), { force: true });
    }
  }
}

/**
 * Resolves the target's OpenTUI native package to the copy in `dir` (sign-lib's
 * prepareSignedOpentui, sign-win-lib's prepareSignedOpentuiDll), so the binary embeds that library instead of the installed one.
 */
function opentuiFrom(target: Target, dir: string): Bun.BunPlugin {
  const filter = new RegExp(`^${target.opentui.replace(/[/.-]/g, "\\$&")}$`);
  return {
    name: "rig-signed-opentui",
    setup(build) {
      build.onResolve({ filter }, () => ({ path: join(dir, "index.bun.js") }));
    },
  };
}

/** No argument: every target. Otherwise the named ones; an unknown name throws. */
export function parseTargets(args: string[]): Target[] {
  if (args.length === 0) return TARGETS;
  return args.map((name) => {
    const target = TARGETS.find((t) => t.name === name);
    if (!target) {
      throw new Error(
        `Unknown target "${name}". Targets: ${TARGETS.map((t) => t.name).join(", ")}`,
      );
    }
    return target;
  });
}

/**
 * One target's build. `RIG_COMPILED` is what `platform/self.ts` reads. The binary must not pick up
 * the bunfig.toml or .env of the project it is started in. The Claude Code binary is not bundled:
 * the SDK finds its per-platform package with a computed `require.resolve` at run time, which the
 * bundler cannot follow, and Rig sets CLAUDE_CODE_EXECUTABLE to the user's install anyway.
 */
export function buildConfig(
  target: Target,
  root: string,
  opts: {
    entry?: string;
    outfile?: string;
    opentuiDir?: string;
    /** The exe's file properties. Bun can only write them when it runs on Windows. */
    windows?: Bun.CompileBuildOptions["windows"];
    /** The commit being built, for the HUD. */
    commit?: BuildCommit | undefined;
  } = {},
): Bun.BuildConfig & { compile: Bun.CompileBuildOptions } {
  return {
    entrypoints: [opts.entry ?? join(root, "src", "main.ts")],
    plugins: [
      createSolidTransformPlugin(),
      ...(opts.opentuiDir ? [opentuiFrom(target, opts.opentuiDir)] : []),
    ],
    define: {
      RIG_COMPILED: "true",
      // No other update address or key (src/update/source.ts), whatever the global scope holds.
      RIG_UPDATE_TEST: "undefined",
      ...(opts.commit ? { RIG_COMMIT: JSON.stringify(opts.commit) } : {}),
      // OpenTUI also imports its musl package, which a glibc system does not install. This drops it.
      ...(target.os === "linux" ? { "process.env.OPENTUI_LIBC": '"glibc"' } : {}),
    },
    compile: {
      target: target.bun,
      outfile: opts.outfile ?? join(root, "dist", target.file),
      autoloadBunfig: false,
      autoloadDotenv: false,
      ...(opts.windows ? { windows: opts.windows } : {}),
    },
  };
}
