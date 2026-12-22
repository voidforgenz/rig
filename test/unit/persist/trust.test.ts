import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isTrusted, trustPath, trustProject } from "../../../src/persist/trust.ts";

const home = () => mkdtempSync(join(tmpdir(), "rig-trust-home-"));
const ROOT = "/work/acme";
const TEXT = '[claude]\nmodel = "fable"\n';
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

describe("trust.json", () => {
  test("no trust file: untrusted", () => {
    expect(isTrusted(home(), ROOT, TEXT)).toBe(false);
  });

  test("trustProject stores the sha256 of the text under the root, and it is then trusted", () => {
    const h = home();
    trustProject(h, ROOT, TEXT);
    expect(JSON.parse(readFileSync(trustPath(h), "utf8"))).toEqual({
      v: 1,
      projects: { [ROOT]: sha(TEXT) },
    });
    expect(isTrusted(h, ROOT, TEXT)).toBe(true);
    // No temp file is left behind.
    expect(readdirSync(h)).toEqual(["trust.json"]);
  });

  test("edited text after trust: untrusted", () => {
    const h = home();
    trustProject(h, ROOT, TEXT);
    expect(isTrusted(h, ROOT, `${TEXT}[observer]\nopen_loops = true\n`)).toBe(false);
    expect(isTrusted(h, ROOT, TEXT.trimEnd())).toBe(false);
  });

  test("trust for one root never matches another", () => {
    const h = home();
    trustProject(h, ROOT, TEXT);
    for (const other of ["/work/acme/", "/work/acme2", "/work", "/work/acme/sub", "work/acme"]) {
      expect(isTrusted(h, other, TEXT)).toBe(false);
    }
  });

  test("a corrupt, other-version or wrongly shaped file is untrusted and never throws", () => {
    const h = home();
    const bad = [
      "{not json",
      "",
      "null",
      "[]",
      JSON.stringify({ v: 2, projects: { [ROOT]: sha(TEXT) } }),
      JSON.stringify({ projects: { [ROOT]: sha(TEXT) } }),
      JSON.stringify({ v: 1, projects: [] }),
      JSON.stringify({ v: 1, projects: { [ROOT]: 5 } }),
      JSON.stringify({ v: 1, projects: { [ROOT]: sha(TEXT).toUpperCase() } }),
    ];
    for (const content of bad) {
      writeFileSync(trustPath(h), content);
      expect(isTrusted(h, ROOT, TEXT)).toBe(false);
    }
  });

  test("inherited object keys are never entries", () => {
    const h = home();
    writeFileSync(trustPath(h), JSON.stringify({ v: 1, projects: {} }));
    for (const root of ["__proto__", "constructor", "toString"]) {
      expect(isTrusted(h, root, "")).toBe(false);
    }
  });

  test("trustProject keeps other projects' entries and replaces this one's", () => {
    const h = home();
    trustProject(h, "/work/other", "x = 1");
    trustProject(h, ROOT, "old");
    trustProject(h, ROOT, TEXT);
    expect(JSON.parse(readFileSync(trustPath(h), "utf8")).projects).toEqual({
      "/work/other": sha("x = 1"),
      [ROOT]: sha(TEXT),
    });
    expect(isTrusted(h, "/work/other", "x = 1")).toBe(true);
    expect(isTrusted(h, ROOT, "old")).toBe(false);
  });

  test("trustProject over a corrupt file starts a fresh one", () => {
    const h = home();
    writeFileSync(trustPath(h), "{nope");
    trustProject(h, ROOT, TEXT);
    expect(isTrusted(h, ROOT, TEXT)).toBe(true);
  });

  test("a relative root is never trusted, even if stored, and never written", () => {
    const h = home();
    writeFileSync(trustPath(h), JSON.stringify({ v: 1, projects: { ".": sha(TEXT) } }));
    expect(isTrusted(h, ".", TEXT)).toBe(false);
    expect(() => trustProject(h, "work/acme", TEXT)).toThrow("not an absolute project root");
    expect(JSON.parse(readFileSync(trustPath(h), "utf8")).projects).toEqual({ ".": sha(TEXT) });
  });

  test("trustProject creates Rig's home when it is missing", () => {
    const h = join(home(), "nested");
    trustProject(h, ROOT, TEXT);
    expect(existsSync(trustPath(h))).toBe(true);
  });
});
