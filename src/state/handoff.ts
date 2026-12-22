/** First sentence of the handoff prompt; also how the transcript recognises a drafting turn. */
export const HANDOFF_MARKER =
  "Write a starter prompt for a fresh Claude Code session that continues this work without access to this conversation.";

/** What the current session is asked for when the user starts a handoff. */
export function handoffPrompt(loops: string[]): string {
  const parts = [
    HANDOFF_MARKER,
    "Include: the goal, the current state (what is done and what is not), the files to read first, decisions already made, and the exact next step.",
  ];
  if (loops.length > 0) {
    parts.push(
      [
        "Open loops from this session:",
        ...loops.map((l) => `- ${l}`),
        "Carry over only the loops that still matter for the next piece of work.",
      ].join("\n"),
    );
  }
  parts.push("Reply with only the prompt text, no preamble.");
  return parts.join(" ");
}

export function isHandoffPrompt(text: string): boolean {
  return text.startsWith(HANDOFF_MARKER);
}
