import { describe, expect, test } from "bun:test";
import { createTheme, detectTerminal, mix, nearest256 } from "../../../../src/ui/theme/theme.ts";

describe("sunken", () => {
  test("the frame colour, per mode and snapped at 256", () => {
    expect(createTheme("dark", "truecolor").sunken).toBe("#110e13");
    expect(createTheme("light", "truecolor").sunken).toBe("#f3eef2");
    expect(createTheme("dark", "256").sunken).toBe(nearest256("#110e13"));
  });
});

describe("info", () => {
  test("the blue for skipped todo stages, per mode and snapped at 256", () => {
    expect(createTheme("dark", "truecolor").info).toBe("#6fb7ff");
    expect(createTheme("light", "truecolor").info).toBe("#2563a8");
    expect(createTheme("dark", "256").info).toBe("#5fafff");
    expect(createTheme("light", "256").info).toBe("#005faf");
  });
});

describe("orange", () => {
  test("the pace colour between yellow and red, per mode and snapped at 256", () => {
    expect(createTheme("dark", "truecolor").orange).toBe("#ff9f43");
    expect(createTheme("light", "truecolor").orange).toBe("#b35c00");
    expect(createTheme("dark", "256").orange).toBe("#ffaf5f");
    expect(createTheme("light", "256").orange).toBe("#af5f00");
  });

  test.each(["light", "dark"] as const)("differs from warn and danger (%s)", (mode) => {
    for (const depth of ["truecolor", "256"] as const) {
      const t = createTheme(mode, depth);
      expect(t.orange).not.toBe(t.warn);
      expect(t.orange).not.toBe(t.danger);
    }
  });
});

describe("bubble shades", () => {
  test("dark Bloom roles", () => {
    const t = createTheme("dark", "truecolor");
    expect([t.bg, t.you, t.claude, t.tool, t.danger]).toEqual([
      "#17141a",
      "#ff5fa2",
      "#5bea8c",
      "#ffd93d",
      "#ff6a4d",
    ]);
    expect(t.fade).toEqual([t.you, t.tool, t.claude]);
    expect(t.accent).toBe(t.you);
  });

  test.each(["light", "dark"] as const)("roles alias accent, ok and warn (%s)", (mode) => {
    for (const depth of ["truecolor", "256"] as const) {
      const t = createTheme(mode, depth);
      expect([t.you, t.claude, t.tool]).toEqual([t.accent, t.ok, t.warn]);
      expect(t.fade).toEqual([t.you, t.tool, t.claude]);
    }
  });

  test("bubbles mix from the role colours", () => {
    const t = createTheme("dark", "truecolor");
    expect(t.youBand).toBe(mix(t.you, t.bg, 0.22));
    expect(t.youBody).toBe(mix(t.you, t.bg, 0.08));
    expect(t.youEdge).toBe(mix(t.you, t.bg, 0.6));
    expect(t.claudeBand).toBe(mix(t.claude, t.bg, 0.18));
    expect(t.claudeBody).toBe(mix(t.claude, t.bg, 0.05));
    expect(t.claudeEdge).toBe(mix(t.claude, t.bg, 0.5));
  });

  test("256 colour keeps roles distinct", () => {
    const t = createTheme("dark", "256");
    expect(new Set([t.you, t.claude, t.tool, t.danger]).size).toBe(4);
  });

  test.each(["light", "dark"] as const)("256: band, body and bg stay distinct (%s)", (mode) => {
    const t = createTheme(mode, "256");
    expect(new Set([t.youBand, t.youBody, t.bg]).size).toBe(3);
    expect(new Set([t.claudeBand, t.claudeBody, t.bg]).size).toBe(3);
  });
});

describe("detectTerminal", () => {
  test("truecolor only when COLORTERM advertises it", () => {
    expect(detectTerminal({ COLORTERM: "truecolor" }).depth).toBe("truecolor");
    expect(detectTerminal({ COLORTERM: "24bit" }).depth).toBe("truecolor");
    expect(detectTerminal({}).depth).toBe("256");
    expect(detectTerminal({ COLORTERM: "yes" }).depth).toBe("256");
  });

  test("Windows Terminal (WT_SESSION set, no COLORTERM) is truecolor", () => {
    expect(detectTerminal({ WT_SESSION: "8f0d1c2e-0000-4000-8000-000000000000" }).depth).toBe(
      "truecolor",
    );
    expect(detectTerminal({ WT_SESSION: "" }).depth).toBe("256");
    expect(detectTerminal({ WT_SESSION: "abc", RIG_COLOR: "256" }).depth).toBe("256");
    expect(detectTerminal({ WT_SESSION: "abc" }, "256").depth).toBe("256");
  });

  test("RIG_COLOR overrides detection", () => {
    expect(detectTerminal({ COLORTERM: "truecolor", RIG_COLOR: "256" }).depth).toBe("256");
    expect(detectTerminal({ RIG_COLOR: "truecolor" }).depth).toBe("truecolor");
  });

  test("config.toml's theme.color applies when RIG_COLOR is not set", () => {
    expect(detectTerminal({ COLORTERM: "truecolor" }, "256").depth).toBe("256");
    expect(detectTerminal({}, "truecolor").depth).toBe("truecolor");
    expect(detectTerminal({ COLORTERM: "truecolor" }, "auto").depth).toBe("truecolor");
    expect(detectTerminal({ RIG_COLOR: "truecolor" }, "256").depth).toBe("truecolor");
  });

  test("names the multiplexer", () => {
    expect(detectTerminal({ TMUX: "/tmp/tmux-501/default,1,0" }).multiplexer).toBe("tmux");
    expect(detectTerminal({ ZELLIJ: "0" }).multiplexer).toBe("zellij");
    expect(detectTerminal({}).multiplexer).toBe("none");
  });
});

describe("nearest256", () => {
  test("snaps to xterm cube and grey ramp entries", () => {
    expect(nearest256("#005fd7")).toBe("#005fd7");
    expect(nearest256("#ff5fa2")).toBe("#ff5faf");
    expect(nearest256("#231e27")).toBe("#262626");
    expect(nearest256("#f1ecf0")).toBe("#eeeeee");
  });
});

describe("createTheme", () => {
  test("uses the Bloom palette in truecolor", () => {
    const dark = createTheme("dark", "truecolor");
    expect(dark.accent).toBe("#ff5fa2");
    expect(dark.raised).toBe("#231e27");
    expect(createTheme("light", "truecolor").accent).toBe("#c8246b");
  });

  test("uses the 256 fallbacks for status colours", () => {
    const dark = createTheme("dark", "256");
    expect(dark.accent).toBe("#ff5faf");
    expect(dark.warn).toBe("#ffd75f");
    expect(createTheme("light", "256").danger).toBe("#d70000");
  });

  test("every 256 token is an xterm palette entry", () => {
    for (const mode of ["light", "dark"] as const) {
      const theme = createTheme(mode, "256");
      for (const [token, hex] of Object.entries(theme)) {
        if (token === "mode" || token === "depth") continue;
        if (token === "fade") continue;
        expect({ token, hex: nearest256(hex) }).toEqual({ token, hex });
      }
    }
  });

  test("hover is a neutral tint, distinct from the background, raised rows and the selection", () => {
    for (const mode of ["light", "dark"] as const) {
      for (const depth of ["truecolor", "256"] as const) {
        const t = createTheme(mode, depth);
        expect(t.hover).toMatch(/^#[0-9a-f]{6}$/);
        const others = [t.bg, t.raised, t.sel];
        expect({ mode, depth, clash: others.includes(t.hover) }).toEqual({
          mode,
          depth,
          clash: false,
        });
      }
    }
  });

  test("attention bands are a tint of the colour over the background", () => {
    const dark = createTheme("dark", "truecolor");
    expect(dark.warnBand).not.toBe(dark.warn);
    expect(dark.warnBand).not.toBe(dark.bg);
    expect(dark.accentBand).toMatch(/^#[0-9a-f]{6}$/);
  });
});
