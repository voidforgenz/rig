import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRedact, redactPath, writeRedact } from "../../../src/persist/redact.ts";

const tempDir = () => mkdtempSync(join(tmpdir(), "rig-redact-"));

test("redactPath is redact.json under home", () => expect(redactPath("/h")).toBe("/h/redact.json"));

test("a missing file is off with the me switch, not recovered", () =>
  expect(readRedact(join(tempDir(), "redact.json"))).toEqual({
    state: { on: false, switches: ["me"] },
    recovered: false,
  }));

test("a valid file is read as written", () => {
  const path = join(tempDir(), "redact.json");
  writeFileSync(path, '{"on":true,"switches":["me","work"]}');
  expect(readRedact(path)).toEqual({
    state: { on: true, switches: ["me", "work"] },
    recovered: false,
  });
});

test("corrupt JSON fails closed", () => {
  const path = join(tempDir(), "redact.json");
  writeFileSync(path, "{");
  expect(readRedact(path)).toEqual({ state: { on: true, switches: ["me"] }, recovered: true });
});

test("a wrong shape fails closed", () => {
  const path = join(tempDir(), "redact.json");
  writeFileSync(path, '{"on":"yes","switches":"me"}');
  expect(readRedact(path)).toEqual({ state: { on: true, switches: ["me"] }, recovered: true });
});

test("an unreadable file fails closed", () => {
  // A directory at the path is present but cannot be read as a file (EISDIR).
  expect(readRedact(tempDir())).toEqual({ state: { on: true, switches: ["me"] }, recovered: true });
});

test("unknown switch names are dropped without a recovery", () => {
  const path = join(tempDir(), "redact.json");
  writeFileSync(path, '{"on":false,"switches":["secrets","bogus"]}');
  expect(readRedact(path)).toEqual({
    state: { on: false, switches: ["secrets"] },
    recovered: false,
  });
});

test("all-unknown switches fall back to me", () => {
  const path = join(tempDir(), "redact.json");
  writeFileSync(path, '{"on":true,"switches":["bogus"]}');
  expect(readRedact(path)).toEqual({ state: { on: true, switches: ["me"] }, recovered: false });
});

test("write orders and dedupes switches, and leaves no temp file", () => {
  const dir = tempDir();
  const path = join(dir, "redact.json");
  writeRedact(path, { on: true, switches: ["work", "me", "work"] });
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ on: true, switches: ["me", "work"] });
  expect(readdirSync(dir)).toEqual(["redact.json"]);
});

test("write then read round-trips", () => {
  const path = join(tempDir(), "sub", "redact.json");
  writeRedact(path, { on: true, switches: ["me", "project", "secrets", "work"] });
  expect(readRedact(path)).toEqual({
    state: { on: true, switches: ["me", "project", "secrets", "work"] },
    recovered: false,
  });
});
