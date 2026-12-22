/** The licences of the npm packages inside the app, for package.ts and installer.ts. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildConfig, TARGETS } from "./build-lib.ts";

/** The licence file's name beside OpenTUI's own, in the archives and the Windows installer. */
export const NPM_LICENSES = "npm-packages.txt";

/**
 * The package folders behind a bundle's input files, relative like them. OpenTUI's native packages
 * are left out: they differ per system and their licences are copied whole.
 */
export function packageDirs(inputs: readonly string[]): string[] {
  const dirs = inputs.flatMap((input) => {
    const dir = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input.replaceAll("\\", "/"))?.[1];
    return dir && !/\/@opentui\/core-[^/]+$/.test(dir) ? [dir] : [];
  });
  return [...new Set(dirs)].sort();
}

/** One package's name, version and licence files. A package without a licence file throws. */
function licenseOf(dir: string): string {
  const { name, version, license } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const files = readdirSync(dir)
    .filter((file) => /^(licen[cs]e|notice|copying)/i.test(file))
    .sort();
  if (files.length === 0) throw new Error(`${name} ${version} has no licence file in ${dir}.`);
  const texts = files.map((file) => readFileSync(join(dir, file), "utf8").trim());
  return `${name} ${version} (${license})\n\n${texts.join("\n\n")}\n`;
}

export function licensesText(dirs: readonly string[]): string {
  const rule = `\n${"=".repeat(80)}\n\n`;
  return ["Rig includes these npm packages.\n", ...dirs.map(licenseOf)].join(rule);
}

/**
 * Every file inside a built Rig, relative to `root`: bundles it as the build does, without writing
 * it. The files are the same for every target except OpenTUI's native library, which stays out.
 */
export async function bundledFiles(root: string): Promise<string[]> {
  const [target] = TARGETS;
  if (!target) throw new Error("No build targets.");
  const { compile: _, ...config } = buildConfig(target, root);
  const { metafile } = await Bun.build({
    ...config,
    target: "bun",
    external: ["@opentui/core-*"],
    metafile: true,
  });
  return Object.keys(metafile?.inputs ?? {});
}

export async function npmLicenses(root: string): Promise<string> {
  const dirs = packageDirs(await bundledFiles(root));
  if (dirs.length === 0) throw new Error("Found no npm packages in the bundle.");
  return licensesText(dirs.map((dir) => join(root, dir)));
}
