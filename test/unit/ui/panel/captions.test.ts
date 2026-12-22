import { describe, expect, test } from "bun:test";
import { SECTIONS } from "../../../../src/ui/panel/sections/index.ts";
import { OBSERVER_CAPTION } from "../../../../src/ui/panel/sections/observer.tsx";

describe("empty section captions", () => {
  test("every caption fits the narrowest panel without clipping", () => {
    const captions = Object.values(SECTIONS).flatMap((section) => section.empty ?? []);
    expect(captions.length).toBeGreaterThan(0);
    for (const caption of [...captions, OBSERVER_CAPTION])
      expect(Bun.stringWidth(caption)).toBeLessThanOrEqual(34);
  });
});
