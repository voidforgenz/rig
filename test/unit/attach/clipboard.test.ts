import { describe, expect, test } from "bun:test";
import { CLIPBOARD_NAME, clipboardImage } from "../../../src/attach/clipboard.ts";
import type { LoadDeps } from "../../../src/attach/load.ts";

const deps: LoadDeps = {
  read: async () => new Uint8Array(),
  info: () => ({ width: 3, height: 2, format: "png" }),
  shrink: async () => undefined,
  newId: () => "c1",
};

describe("clipboardImage", () => {
  test("no image on the clipboard gives nothing", async () => {
    expect(await clipboardImage(async () => undefined, deps)).toBeUndefined();
  });

  test("an image on the clipboard becomes an attachment", async () => {
    const result = await clipboardImage(async () => new Uint8Array([1, 2]), deps);
    expect(result).toMatchObject({
      ok: true,
      attachment: { id: "c1", name: CLIPBOARD_NAME, width: 3, height: 2, data: "AQI=" },
    });
  });
});
