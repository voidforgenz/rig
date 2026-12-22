import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bundledFiles,
  licensesText,
  npmLicenses,
  packageDirs,
} from "../../../scripts/licenses-lib.ts";

const root = join(import.meta.dir, "../../..");

test("packageDirs: each package once, nested and Windows paths too, no native OpenTUI", () => {
  expect(
    packageDirs([
      "src/main.ts",
      "node_modules/zod/index.js",
      "node_modules/zod/v4/core.js",
      "node_modules/@scope/a/x.js",
      "node_modules/@scope/a/node_modules/b/y.js",
      "node_modules\\diff\\lib\\index.js",
      "node_modules/@opentui/core/index.js",
      "node_modules/@opentui/core-linux-x64/libopentui.so",
    ]),
  ).toEqual([
    "node_modules/@opentui/core",
    "node_modules/@scope/a",
    "node_modules/@scope/a/node_modules/b",
    "node_modules/diff",
    "node_modules/zod",
  ]);
});

describe("licensesText", () => {
  function pkg(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "rig-license-"));
    mkdirSync(join(dir, "lib"));
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "thing", version: "1.2.3", license: "MIT" }),
    );
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    return dir;
  }

  test("name, version, licence and the full text of every licence file", () => {
    const text = licensesText([
      pkg({ LICENSE: "The licence.\n", NOTICE: "The notice.\n", "README.md": "Not this." }),
    ]);
    expect(text).toContain("thing 1.2.3 (MIT)\n\nThe licence.\n\nThe notice.\n");
    expect(text).not.toContain("Not this.");
  });

  test("a package without a licence file fails and is named", () => {
    expect(() => licensesText([pkg({})])).toThrow("thing 1.2.3 has no licence file");
  });
});

test("every dependency of Rig is in the real list", async () => {
  const text = await npmLicenses(root);
  const { dependencies } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  for (const [name, version] of Object.entries(dependencies)) {
    expect(text).toContain(`${name} ${version} (`);
  }
  // Only reached through the adapter.
  expect(text).toContain("@anthropic-ai/claude-agent-sdk ");
}, 20_000);

test("Claude Code itself is not in the app, only the SDK's JavaScript that starts it", async () => {
  const files = (await bundledFiles(root)).map((file) => file.replaceAll("\\", "/"));
  const sdk = files.filter((file) => file.includes("@anthropic-ai/"));
  expect(sdk.length).toBeGreaterThan(0);
  // The SDK's own platform packages (`claude-agent-sdk-darwin-arm64`, ...) hold a `claude` program.
  expect(sdk.filter((file) => !/@anthropic-ai\/[a-z-]+\/.+\.(m?js|json)$/.test(file))).toEqual([]);
  expect(files.filter((file) => /claude-agent-sdk-|@anthropic-ai\/claude-code/.test(file))).toEqual(
    [],
  );
}, 20_000);

test("Bun's own licence is kept for the version the app is built with, and no other", () => {
  const files = readdirSync(join(root, "packaging", "licenses"));
  expect(files).toEqual([`bun-${Bun.version}.md`]);
});
