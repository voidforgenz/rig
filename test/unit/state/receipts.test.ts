import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../src/state/events.ts";
import { handoffPrompt } from "../../../src/state/handoff.ts";
import { initialTranscript, reduceTranscript } from "../../../src/state/transcript.ts";
import { stamp } from "../../support/events.ts";

const S = "m";
const prompt = (text: string): RigEventBody => ({ type: "user_prompt", sessionId: S, text });
const echo = (text: string): RigEventBody => ({ type: "prompt_read", sessionId: S, text });
const end = (stopReason = "end_turn"): RigEventBody => ({
  type: "turn_end",
  sessionId: S,
  stopReason,
});
const says = (role: "agent" | "thought" | "user"): RigEventBody => ({
  type: "message_chunk",
  sessionId: S,
  role,
  text: "x",
});

/** Each user row as `sent`, the second it was read at, or `none`. */
function receipts(...bodies: RigEventBody[]) {
  const state = stamp(bodies).reduce(reduceTranscript, initialTranscript(S));
  return state.items.flatMap((item) => {
    if (item.kind !== "user") return [];
    const time = state.times[item.key];
    return [time?.readAt !== undefined ? time.readAt / 1000 : time?.sent ? "sent" : "none"];
  });
}

describe("read receipts", () => {
  test("a message taken back goes, and the read ones keep their times", () => {
    const back: RigEventBody = { type: "prompt_withdrawn", sessionId: S, key: "e3" };
    const working = [prompt("a"), echo("a"), prompt("b"), prompt("c"), back];
    expect(receipts(...working)).toEqual([2, "sent"]);
    expect(receipts(...working, echo("c"))).toEqual([2, 6]);
  });

  test("a prompt is sent, then read when Claude Code sends it back", () => {
    expect(receipts(prompt("a"))).toEqual(["sent"]);
    expect(receipts(prompt("a"), echo("a"))).toEqual([2]);
  });

  test("a mid-turn prompt stays sent through other output until it is read itself", () => {
    const working = [prompt("a"), echo("a"), prompt("b"), says("agent")];
    expect(receipts(...working)).toEqual([2, "sent"]);
    expect(receipts(...working, echo("b"))).toEqual([2, 5]);
  });

  test("the same text sent twice is read one at a time", () => {
    const both = [prompt("ok"), prompt("ok"), echo("ok")];
    expect(receipts(...both)).toEqual([3, "sent"]);
    expect(receipts(...both, echo("ok"))).toEqual([3, 4]);
  });

  test("reading a later prompt means the earlier ones were read", () => {
    expect(receipts(prompt("a"), prompt("b"), prompt("c"), echo("b"))).toEqual([4, 4, "sent"]);
  });

  test("text that comes back changed counts for the oldest unread prompt", () => {
    expect(receipts(prompt("a "), prompt("b"), echo("a"))).toEqual([3, "sent"]);
  });

  test("a command is never sent back: its first output reads it", () => {
    expect(receipts(prompt("/context"), says("agent"))).toEqual([2]);
    expect(receipts(prompt("a"), says("thought"))).toEqual([2]);
    const tool: RigEventBody = { type: "tool_call", sessionId: S, toolCallId: "t" };
    expect(receipts(prompt("a"), tool)).toEqual([2]);
  });

  test("a finished turn read everything; a stopped one leaves the unread at sent", () => {
    expect(receipts(prompt("a"), prompt("b"), end())).toEqual([3, 3]);
    expect(receipts(prompt("a"), echo("a"), prompt("b"), end("cancelled"))).toEqual([2, "sent"]);
  });

  test("a prompt left unread by a stopped turn is not read by the next one", () => {
    expect(receipts(prompt("a"), end("cancelled"), prompt("b"), echo("b"))).toEqual(["sent", 4]);
  });

  test("replayed history and queued prompts have no receipt; a queued one gets it when sent", () => {
    expect(receipts(says("user"), says("agent"))).toEqual(["none"]);
    expect(receipts({ type: "prompt_queued", text: "a" })).toEqual(["none"]);
    expect(
      receipts(
        { type: "prompt_queued", text: "a" },
        { type: "user_prompt", sessionId: S, text: "a", queuedSeq: 1 },
      ),
    ).toEqual(["sent"]);
  });

  test("Rig's own hidden prompt, and an echo with nothing unread, change nothing", () => {
    const hidden = handoffPrompt([]);
    expect(receipts(prompt("a"), prompt(hidden), echo(hidden))).toEqual(["sent"]);
    expect(receipts(prompt("a"), echo("a"), echo("a"))).toEqual([2]);
  });
});
