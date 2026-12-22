import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  attachBytes,
  type LoadDeps,
  loadImagePath,
  MAX_BASE64,
  MAX_EDGE,
  realLoadDeps,
} from "../../../src/attach/load.ts";

/** A real 1x1 PNG. */
const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
    "base64",
  ),
);

function fakeDeps(over: Partial<LoadDeps> = {}): LoadDeps & { shrunk: number[] } {
  const shrunk: number[] = [];
  return {
    shrunk,
    read: async () => PNG,
    info: () => ({ width: 100, height: 50, format: "png" }),
    shrink: async (bytes, maxEdge) => {
      shrunk.push(maxEdge);
      return bytes;
    },
    newId: () => "id1",
    ...over,
  };
}

const errno = (code: string) => Object.assign(new Error(code), { code });

describe("loadImagePath", () => {
  test("reads the file and names the attachment after it", async () => {
    const result = await loadImagePath("/tmp/x/Screenshot 1.png", fakeDeps());
    expect(result).toEqual({
      ok: true,
      attachment: {
        id: "id1",
        name: "Screenshot 1.png",
        mimeType: "image/png",
        width: 100,
        height: 50,
        data: Buffer.from(PNG).toString("base64"),
      },
    });
  });

  test("a missing file says it is gone", async () => {
    const deps = fakeDeps({
      read: async () => {
        throw errno("ENOENT");
      },
    });
    expect(await loadImagePath("/tmp/x/a.png", deps)).toEqual({
      ok: false,
      name: "a.png",
      reason: "the file is gone",
    });
  });

  test("an unreadable file says permission was denied", async () => {
    const deps = fakeDeps({
      read: async () => {
        throw errno("EACCES");
      },
    });
    const result = await loadImagePath("/tmp/x/a.png", deps);
    expect(result).toEqual({ ok: false, name: "a.png", reason: "permission denied" });
  });

  test("other read errors pass their message on", async () => {
    const deps = fakeDeps({
      read: async () => {
        throw new Error("disk on fire");
      },
    });
    const result = await loadImagePath("/tmp/x/a.png", deps);
    expect(result).toEqual({ ok: false, name: "a.png", reason: "disk on fire" });
  });
});

describe("attachBytes", () => {
  test("the type comes from the decoded image, not the name", async () => {
    const deps = fakeDeps({ info: () => ({ width: 10, height: 10, format: "jpeg" }) });
    const result = await attachBytes(PNG, "misnamed.png", deps);
    expect(result.ok && result.attachment.mimeType).toBe("image/jpeg");
  });

  test("bytes that are not an image are refused", async () => {
    const deps = fakeDeps({
      info: () => {
        throw new Error("unsupported image format");
      },
    });
    expect(await attachBytes(new Uint8Array([1, 2, 3]), "a.png", deps)).toEqual({
      ok: false,
      name: "a.png",
      reason: "not an image Rig can read",
    });
  });

  test("an image within the long-edge limit is not shrunk", async () => {
    const deps = fakeDeps({ info: () => ({ width: MAX_EDGE, height: 10, format: "png" }) });
    await attachBytes(PNG, "a.png", deps);
    expect(deps.shrunk).toEqual([]);
  });

  test("a larger image is shrunk to the long-edge limit and re-measured", async () => {
    const small = new Uint8Array([9, 9]);
    let calls = 0;
    const deps = fakeDeps({
      info: () =>
        calls++ === 0
          ? { width: 5120, height: 2880, format: "png" }
          : { width: MAX_EDGE, height: 1449, format: "png" },
      shrink: async () => small,
    });
    const result = await attachBytes(PNG, "big.png", deps);
    expect(result).toMatchObject({
      ok: true,
      attachment: { width: MAX_EDGE, height: 1449, data: Buffer.from(small).toString("base64") },
    });
  });

  test("when shrinking fails the original is kept if it fits", async () => {
    const deps = fakeDeps({
      info: () => ({ width: 3000, height: 2000, format: "png" }),
      shrink: async () => undefined,
    });
    const result = await attachBytes(PNG, "a.png", deps);
    expect(result).toMatchObject({ ok: true, attachment: { width: 3000, height: 2000 } });
  });

  test("a side over 8000 px is refused when it can't be shrunk", async () => {
    const deps = fakeDeps({
      info: () => ({ width: 9000, height: 100, format: "png" }),
      shrink: async () => undefined,
    });
    expect(await attachBytes(PNG, "a.png", deps)).toEqual({
      ok: false,
      name: "a.png",
      reason: "it is larger than 8000 px and couldn't be shrunk",
    });
  });

  test("over 10 MB once encoded is refused", async () => {
    const big = new Uint8Array(Math.ceil((MAX_BASE64 * 3) / 4) + 3);
    const deps = fakeDeps({ shrink: async () => undefined });
    expect(await attachBytes(big, "a.png", deps)).toEqual({
      ok: false,
      name: "a.png",
      reason: "it is over 10 MB",
    });
  });
});

describe("realLoadDeps", () => {
  const hasSips = Bun.which("sips") !== null;

  test("info reads a real PNG's size and format", () => {
    expect(realLoadDeps().info(PNG)).toEqual({ width: 1, height: 1, format: "png" });
  });

  test("read reports a missing file with ENOENT", async () => {
    const error = await realLoadDeps()
      .read("/nonexistent/rig-test.png")
      .catch((e: unknown) => e);
    expect((error as { code?: string }).code).toBe("ENOENT");
  });

  test.skipIf(!hasSips)("shrink brings a wide PNG down to the long edge", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rig-load-test-"));
    try {
      const tiny = join(dir, "tiny.png");
      const wide = join(dir, "wide.png");
      writeFileSync(tiny, PNG);
      Bun.spawnSync(["sips", "-z", "10", "3000", tiny, "--out", wide]);
      const deps = realLoadDeps();
      const shrunk = await deps.shrink(await Bun.file(wide).bytes(), 500);
      expect(shrunk && deps.info(shrunk)).toMatchObject({ width: 500, format: "png" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
