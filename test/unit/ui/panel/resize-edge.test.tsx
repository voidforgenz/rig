import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { createSignal } from "solid-js";
import { ResizeEdge } from "../../../../src/ui/panel/resize-edge.tsx";
import { createTheme } from "../../../../src/ui/theme/theme.ts";
import { ThemeContext } from "../../../../src/ui/theme/theme-context.ts";

const theme = createTheme("dark", "truecolor");
const clamp = (n: number) => Math.min(40, Math.max(10, n));

/** An edge beside a 20-wide block: left of the block for `left`, right of it for `right`. */
async function mount(side: "left" | "right", startWidth: number) {
  const widths: number[] = [];
  let ended = 0;
  const setup = await testRender(
    () => {
      const [w, setW] = createSignal(startWidth);
      return (
        <ThemeContext.Provider value={theme}>
          <box flexDirection="row" width={80} height={4}>
            {side === "left" ? <box flexGrow={1} /> : null}
            {side === "right" ? <box width={w()} flexShrink={0} /> : null}
            <ResizeEdge
              side={side}
              width={w()}
              clamp={clamp}
              onResize={(n) => {
                widths.push(n);
                setW(n);
              }}
              onResizeEnd={() => {
                ended++;
              }}
            />
            {side === "left" ? <box width={w()} flexShrink={0} /> : null}
          </box>
        </ThemeContext.Provider>
      );
    },
    { width: 80, height: 4 },
  );
  await setup.renderOnce();
  return { setup, widths, ended: () => ended };
}

const hex = (rgba: { buffer: ArrayLike<number> } | undefined) => {
  const b = rgba?.buffer;
  return b
    ? `#${[b[0], b[1], b[2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`
    : "";
};
async function fgAt(setup: Awaited<ReturnType<typeof mount>>["setup"], x: number) {
  await setup.renderOnce();
  let col = 0;
  for (const span of setup.captureSpans().lines[1]?.spans ?? []) {
    const w = [...span.text].length;
    if (x < col + w) return hex(span.fg);
    col += w;
  }
  return "";
}

describe("ResizeEdge", () => {
  test("a right-side edge grows the width as it is dragged right", async () => {
    const { setup, widths, ended } = await mount("right", 20);
    await setup.mockMouse.drag(20, 1, 26, 1);
    expect(widths.at(-1)).toBe(26);
    expect(ended()).toBe(1);
  });

  test("a left-side edge grows the width as it is dragged left", async () => {
    const { setup, widths, ended } = await mount("left", 20);
    await setup.mockMouse.drag(59, 1, 53, 1);
    expect(widths.at(-1)).toBe(26);
    expect(ended()).toBe(1);
  });

  test("the drag goes through the clamp", async () => {
    const { setup, widths } = await mount("right", 20);
    await setup.mockMouse.drag(20, 1, 70, 1);
    expect(widths.at(-1)).toBe(40);
    await setup.renderOnce();
    await setup.mockMouse.drag(40, 1, 0, 1);
    expect(widths.at(-1)).toBe(10);
  });

  test("the edge is accent while hovered, border otherwise", async () => {
    const { setup } = await mount("right", 20);
    expect(await fgAt(setup, 20)).toBe(theme.border);
    await setup.mockMouse.moveTo(20, 1);
    expect(await fgAt(setup, 20)).toBe(theme.accent);
  });
});
