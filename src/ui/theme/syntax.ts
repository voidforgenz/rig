import { type CliRenderer, SyntaxStyle } from "@opentui/core";
import { codeStyles, type Theme } from "./theme.ts";

/** Colours for code, markdown and, under `command`, the slash commands in the input. */
export function createSyntax(t: Theme, renderer: CliRenderer, command: string): SyntaxStyle {
  return SyntaxStyle.fromStyles(
    {
      ...codeStyles(t),
      default: { fg: t.fg },
      conceal: { fg: t.subtle },
      "markup.heading": { fg: t.fg, bold: true },
      "markup.strong": { fg: t.fg, bold: true },
      "markup.italic": { fg: t.fg, italic: true },
      "markup.strikethrough": { fg: t.muted },
      "markup.raw": { fg: t.accent },
      "markup.link": { fg: t.danger },
      "markup.link.label": { fg: t.danger },
      "markup.link.url": { fg: t.danger },
      "markup.list": { fg: t.muted },
      "markup.quote": { fg: t.muted, italic: true },
      [command]: { fg: t.accent, bold: true },
    },
    renderer.nativeScene,
  );
}
