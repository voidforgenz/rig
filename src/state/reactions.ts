/** Emoji reactions: Claude nods at a message sent while it works, and Rig draws it on that bubble. */

/** All two cells wide in a terminal, so a bubble's outline stays straight. */
export const REACTIONS = ["👍", "👀", "💡", "🎉", "🙏", "😂"] as const;
export type Reaction = (typeof REACTIONS)[number];

/** Appended to the system prompt after the stage instruction. */
export const REACTION_INSTRUCTION =
  "The user can send messages while you work. When one of them changes what you are doing or deserves a nod, react to it as soon as you read it, before your next tool call, with a line of its own: `Reaction: ` and one of 👍 (got it), 👀 (looking into it), 💡 (good idea), 🎉 (celebrating), 🙏 (thanks) or 😂 (funny). The user sees only the emoji, on their message. Don't mention the reaction. Skip messages that need none, and never react to the message that starts a turn.";

/** A first line `Reaction:` with nothing a person would read after it: an emoji, or still arriving. */
const REACTION_LINE = /^\s*Reaction:([^\p{L}\p{N}\n]*)(?:\n+|$)/u;

/** An agent message without its reaction line, and the reaction if it is one Rig draws. */
export function splitReaction(text: string): { body: string; reaction?: Reaction } {
  const line = REACTION_LINE.exec(text);
  if (!line) return { body: text };
  const body = text.slice(line[0].length);
  const reaction = REACTIONS.find((emoji) => emoji === line[1]?.trim());
  return reaction ? { body, reaction } : { body };
}
