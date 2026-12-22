import { describe, expect, test } from "bun:test";
import { findLeaks, nameWords } from "../../../scripts/leak-lib.ts";

describe("nameWords", () => {
  test("each part of three letters or more", () => {
    expect(nameWords("Tess van O. Okafor-Lee")).toEqual(["Tess", "van", "Okafor", "Lee"]);
    expect(nameWords("")).toEqual([]);
  });
});

describe("findLeaks", () => {
  test("whole words, any case, by line and word number, never the word itself", () => {
    expect(findLeaks("ok\nfor ACME and tess\n", ["acme", "Tess"])).toEqual([
      "2: private word 1",
      "2: private word 2",
    ]);
  });

  test("a word inside a longer one is not a hit; beside punctuation it is", () => {
    expect(findLeaks("acmeology", ["acme"])).toEqual([]);
    expect(findLeaks("~/work/acme/x.ts", ["acme"])).toEqual(["1: private word 1"]);
    expect(findLeaks("client_acme_old", ["acme"])).toEqual(["1: private word 1"]);
  });

  test("paths and emails are matched as they are written", () => {
    expect(findLeaks("at /Users/tess/x", ["/Users/tess"])).toEqual(["1: private word 1"]);
    expect(findLeaks("tessXexample.com", ["tess.example.com"])).toEqual([]);
  });

  test("the owner's name is fine as owner, repo or website, and nowhere else", () => {
    const words = ["voidforge"];
    expect(findLeaks("Copyright 2026 Voidforge Limited", words)).toEqual([]);
    expect(findLeaks("github.com/voidforgenz/rig, https://voidforge.nz", words)).toEqual([]);
    expect(findLeaks("~/work/voidforge/x.ts", words)).toEqual(["1: private word 1"]);
  });
});
