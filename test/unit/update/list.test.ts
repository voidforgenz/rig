import { describe, expect, test } from "bun:test";
import { isNewer, readUpdateList, type UpdateFile } from "../../../src/update/list.ts";
import { testFile, testKey } from "../../support/update.ts";

const key = testKey();
const SYSTEM = "darwin-arm64";
const list = (more: object = {}) =>
  JSON.stringify({ v: 1, version: "1.2.0", files: { [SYSTEM]: testFile() }, ...more });
const read = (text: string, more: Partial<Parameters<typeof readUpdateList>[0]> = {}) =>
  readUpdateList({
    text,
    signature: key.sign(text),
    publicKey: key.publicKey,
    current: "1.1.0",
    system: SYSTEM,
    ...more,
  });

test("a signed, newer list for this system is an update", () => {
  expect(read(list())).toEqual({ ok: true, version: "1.2.0", file: testFile() });
});

test("the signature file may end in a newline, and unknown extra keys are allowed", () => {
  const text = list({ note: "later versions may add this" });
  expect(read(text, { signature: `${key.sign(text)}\n` }).ok).toBe(true);
});

describe("refused", () => {
  const why = (r: ReturnType<typeof read>) => (r.ok ? "accepted" : r.why);

  test("one changed byte", () => {
    const text = list();
    const changed = text.replace("1.2.0", "1.3.0");
    expect(why(read(changed, { signature: key.sign(text) }))).toBe("signature");
    expect(why(read(`${text} `, { signature: key.sign(text) }))).toBe("signature");
  });

  test("another key's signature, an empty one, and one that isn't a signature", () => {
    const text = list();
    for (const signature of [testKey().sign(text), "", "not base64 !", "QUJD"]) {
      expect(why(read(text, { signature }))).toBe("signature");
    }
  });

  test("everything, when Rig has no key or a broken one", () => {
    for (const publicKey of ["", "QUJD"]) {
      expect(why(read(list(), { publicKey }))).toBe("signature");
    }
  });

  test("a shape this Rig doesn't know, even when signed", () => {
    const file = (more: object) => list({ files: { [SYSTEM]: { ...testFile(), ...more } } });
    for (const text of [
      "not json",
      "[]",
      list({ v: 2 }),
      list({ version: undefined }),
      list({ files: undefined }),
      file({ sha256: "abc" }),
      file({ app: undefined }),
      file({ size: 0 }),
      file({ size: 1.5 }),
      file({ archive: "../rig.zip" }),
      file({ archive: "https://example.com/rig.zip" }),
      file({ archive: ".hidden.zip" }),
      file({ archive: "rig.exe" }),
    ]) {
      expect(why(read(text))).toBe("shape");
    }
  });

  test("the same version, an older one, and a pre-release", () => {
    for (const version of ["1.1.0", "1.0.9", "0.9.0"]) {
      expect(why(read(list({ version })))).toBe("not newer");
    }
    for (const version of ["1.2.0-beta.1", "1.2", "v1.2.0", "01.2.0", "1.2.0+build", "latest"]) {
      expect(why(read(list({ version })))).toBe("shape");
    }
  });

  test("a list without this system", () => {
    const files: Record<string, UpdateFile> = { "linux-x64": testFile() };
    expect(why(read(list({ files })))).toBe("no app");
    expect(why(read(list(), { system: "constructor" }))).toBe("no app");
  });
});

test("versions compare as numbers", () => {
  expect(isNewer("1.10.0", "1.9.9")).toBe(true);
  expect(isNewer("2.0.0", "1.99.99")).toBe(true);
  expect(isNewer("1.1.0", "1.1.0")).toBe(false);
  expect(isNewer("1.1.1", "1.1.0")).toBe(true);
  expect(isNewer("junk", "1.1.0")).toBe(false);
});
