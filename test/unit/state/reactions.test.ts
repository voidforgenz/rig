import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../src/state/events.ts";
import { REACTION_INSTRUCTION, REACTIONS, splitReaction } from "../../../src/state/reactions.ts";
import { initialTranscript, reduceTranscript } from "../../../src/state/transcript.ts";
import { stamp } from "../../support/events.ts";

const S = "m";
const prompt = (text: string): RigEventBody => ({ type: "user_prompt", sessionId: S, text });
const echo = (text: string): RigEventBody => ({ type: "prompt_read", sessionId: S, text });
const chunk = (role: "agent" | "user", text: string, messageId = "r"): RigEventBody => ({
  type: "message_chunk",
  sessionId: S,
  role,
  text,
  messageId,
});

/** The reaction on each user row. */
const reactions = (...bodies: RigEventBody[]) =>
  stamp(bodies)
    .reduce(reduceTranscript, initialTranscript(S))
    .items.flatMap((i) => (i.kind === "user" ? [i.reaction] : []));

describe("splitReaction", () => {
  test("takes the first line and leaves the rest", () => {
    expect(splitReaction("Reaction: 👍")).toEqual({ body: "", reaction: "👍" });
    expect(splitReaction("Reaction: 👀\n\nLooking now.")).toEqual({
      body: "Looking now.",
      reaction: "👀",
    });
  });

  test("a line still arriving, or an emoji Rig doesn't draw, is hidden with no reaction", () => {
    expect(splitReaction("Reaction: ")).toEqual({ body: "" });
    expect(splitReaction("Reaction: 🚀\nOn it.")).toEqual({ body: "On it." });
  });

  test("prose about reactions is left alone", () => {
    for (const text of [
      "Reaction: users liked it",
      "React",
      "Done.\nReaction: 👍",
      "Reaction: 👍 is what I'd send",
    ]) {
      expect(splitReaction(text)).toEqual({ body: text });
    }
  });

  test("every reaction is two cells wide and named in the instruction", () => {
    for (const emoji of REACTIONS) {
      expect(Bun.stringWidth(emoji)).toBe(2);
      expect(REACTION_INSTRUCTION).toContain(emoji);
    }
  });
});

describe("which message gets the reaction", () => {
  const working = [prompt("a"), echo("a"), prompt("b"), prompt("c"), prompt("d")];

  test("the newest one read, not one still waiting", () => {
    expect(reactions(...working, echo("b"), echo("c"), chunk("agent", "Reaction: 👍"))).toEqual([
      undefined,
      undefined,
      "👍",
      undefined,
    ]);
  });

  test("a line that arrives in pieces counts once whole", () => {
    const pieces = [chunk("agent", "Reaction: "), chunk("agent", "🎉"), chunk("agent", "\nNice.")];
    expect(reactions(prompt("a"), echo("a"), prompt("b"), echo("b"), ...pieces)).toEqual([
      undefined,
      "🎉",
    ]);
  });

  test("a reaction to the message that opened the turn is dropped", () => {
    expect(reactions(prompt("a"), echo("a"), chunk("agent", "Reaction: 👍"))).toEqual([undefined]);
    const earlier = [prompt("a"), echo("a"), prompt("b"), echo("b")];
    const end: RigEventBody = { type: "turn_end", sessionId: S, stopReason: "end_turn" };
    expect(
      reactions(...earlier, end, prompt("c"), echo("c"), chunk("agent", "Reaction: 👍")),
    ).toEqual([undefined, undefined, undefined]);
  });

  test("a subagent's text never reacts", () => {
    const child = { ...chunk("agent", "Reaction: 👍"), parentToolUseId: "t" } as RigEventBody;
    expect(reactions(prompt("a"), echo("a"), prompt("b"), echo("b"), child)).toEqual([
      undefined,
      undefined,
    ]);
  });

  test("replayed history puts it on the message above", () => {
    expect(
      reactions(
        chunk("user", "a", "1"),
        chunk("agent", "working", "2"),
        chunk("user", "b", "3"),
        chunk("agent", "Reaction: 💡", "4"),
      ),
    ).toEqual([undefined, "💡"]);
  });
});
