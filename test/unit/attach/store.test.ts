import { describe, expect, test } from "bun:test";
import type { Attachment } from "../../../src/attach/load.ts";
import { createAttachmentStore, refOf } from "../../../src/attach/store.ts";

const shot: Attachment = {
  id: "a1",
  name: "shot.png",
  mimeType: "image/png",
  width: 10,
  height: 5,
  data: "AAAA",
};

describe("attachment store", () => {
  test("put returns the ref without the bytes, get returns the bytes", () => {
    const store = createAttachmentStore();
    expect(store.put(shot)).toEqual({
      id: "a1",
      name: "shot.png",
      mimeType: "image/png",
      width: 10,
      height: 5,
    });
    expect(store.get("a1")).toEqual(shot);
  });

  test("an unknown id is undefined", () => {
    expect(createAttachmentStore().get("nope")).toBeUndefined();
  });

  test("refOf drops the data", () => {
    expect("data" in refOf(shot)).toBe(false);
  });
});
