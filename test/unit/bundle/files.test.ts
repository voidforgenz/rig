import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { BUNDLE_FILES, BUNDLE_SOURCE_DIR } from "../../../src/bundle/files";

function onDisk(): string[] {
  return readdirSync(BUNDLE_SOURCE_DIR, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) =>
      `${e.parentPath}/${e.name}`.slice(BUNDLE_SOURCE_DIR.length + 1).replaceAll("\\", "/"),
    )
    .sort();
}

describe("bundle files", () => {
  test("the manifest lists exactly the files on disk", () => {
    const disk = onDisk();
    const listed = Object.keys(BUNDLE_FILES).sort();
    const missing = disk.filter((f) => !listed.includes(f));
    const extra = listed.filter((f) => !disk.includes(f));
    expect({ missingFromManifest: missing, notOnDisk: extra }).toEqual({
      missingFromManifest: [],
      notOnDisk: [],
    });
  });

  test("every value exists and has the bytes of the disk file", () => {
    for (const [rel, path] of Object.entries(BUNDLE_FILES)) {
      expect(existsSync(path), rel).toBe(true);
      const a = readFileSync(path);
      const b = readFileSync(`${BUNDLE_SOURCE_DIR}/${rel}`);
      expect(a.equals(b), rel).toBe(true);
    }
  });
});
