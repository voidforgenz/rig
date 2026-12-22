import { expect, test } from "bun:test";
import { codeStyles, createTheme } from "../../../../src/ui/theme/theme.ts";
import { registerGrammars } from "../../../../src/ui/transcript/grammars.ts";
import { mountApp, SID } from "../../../support/ui.tsx";

const theme = createTheme("dark", "truecolor");

function hex(rgba: { buffer: ArrayLike<number> } | undefined): string | undefined {
  const b = rgba?.buffer;
  if (!b) return undefined;
  return `#${[b[0], b[1], b[2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`;
}

test("code tokens take Bloom colours; variables keep the text colour", () => {
  const s = codeStyles(theme);
  expect(s.keyword).toEqual({ fg: theme.accent, bold: true });
  expect(s.tag).toEqual({ fg: theme.accent });
  expect(s.string).toEqual({ fg: theme.ok });
  for (const k of ["number", "constant", "boolean", "attribute"])
    expect(s[k]).toEqual({ fg: theme.warn });
  expect(s.type).toEqual({ fg: theme.fg, bold: true });
  expect(s.function).toEqual({ fg: theme.fg, bold: true });
  expect(s.comment).toEqual({ fg: theme.muted, italic: true });
  expect(s.punctuation).toEqual({ fg: theme.subtle });
  expect(s.operator).toEqual({ fg: theme.subtle });
  expect(s.variable).toBeUndefined();
});

test("a python block in Claude's reply shows its keyword in pink", async () => {
  registerGrammars();
  const { setup, frame } = await mountApp({
    events: [
      { type: "user_prompt", sessionId: SID, text: "go" },
      {
        type: "message_chunk",
        sessionId: SID,
        role: "agent",
        messageId: "a1",
        text: "Here:\n\n```py\ndef retry(times):\n    return 'again'\n```\n",
      },
      { type: "turn_end", sessionId: SID, stopReason: "end_turn" },
    ],
  });
  const fgOf = (text: string) =>
    hex(
      setup
        .captureSpans()
        .lines.flatMap((l) => l.spans)
        .find((s) => s.text.trim() === text)?.fg,
    );
  // Highlighting runs in a worker; give it a moment to land.
  for (let i = 0; i < 40 && fgOf("def") !== theme.accent; i++) {
    await Bun.sleep(50);
    await frame();
  }
  expect(fgOf("def")).toBe(theme.accent);
  expect(fgOf("'again'")).toBe(theme.ok);
}, 10_000);
