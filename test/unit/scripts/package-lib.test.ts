import { describe, expect, test } from "bun:test";
import { TARGETS } from "../../../scripts/build-lib.ts";
import { downloadOf, isLicense, sumsText } from "../../../scripts/package-lib.ts";

test("each app's names on a release, with no version in them", () => {
  expect(TARGETS.map(downloadOf).map((d) => [d.built, d.app, d.archive, d.inside])).toEqual([
    ["rig-darwin-arm64", "rig-macos-arm64", "rig-macos-arm64.zip", "rig"],
    ["rig-windows-x64.exe", "rig-windows-x64.exe", "rig-windows-x64.zip", "rig.exe"],
    ["rig-windows-arm64.exe", "rig-windows-arm64.exe", "rig-windows-arm64.zip", "rig.exe"],
    ["rig-linux-x64", "rig-linux-x64", "rig-linux-x64.tar.gz", "rig"],
    ["rig-linux-arm64", "rig-linux-arm64", "rig-linux-arm64.tar.gz", "rig"],
  ]);
});

test("an archive carries OpenTUI's licence files and nothing else of its package", () => {
  const names = ["LICENSE", "LICENSE-FFMPEG", "PATENTS-LIBWEBP", "AUTHORS-LIBWEBP"];
  expect([...names, "FFMPEG-SOURCE.md"].every(isLicense)).toBe(true);
  expect(["index.js", "package.json", "README.md", "libopentui.dylib"].some(isLicense)).toBe(false);
});

describe("sumsText", () => {
  test("sha256sum's format, by file name, folders left out", () => {
    const [a, b] = ["a".repeat(64), "b".repeat(64)];
    expect(
      sumsText([
        { file: "/out/z.zip", sha256: a },
        { file: "/out/b.exe", sha256: b },
      ]),
    ).toBe(`${b}  b.exe\n${a}  z.zip\n`);
  });
});
