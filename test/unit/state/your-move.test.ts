import { describe, expect, test } from "bun:test";
import type { TranscriptItem } from "../../../src/state/transcript.ts";
import { initialTranscript } from "../../../src/state/transcript.ts";
import { firstCommand, splitYourMove, trayOf } from "../../../src/state/your-move.ts";

describe("splitYourMove", () => {
  test.each(["Your move:", "**Your move:**", "## Your move", "**Your move**:"])(
    "marker %s",
    (m) => {
      expect(splitYourMove(`Done.\n\n${m}\n1. Do it`, true)).toEqual({
        body: "Done.",
        steps: ["Do it"],
      });
    },
  );

  test("steps are lifted and the body keeps the reply", () =>
    expect(
      splitYourMove("Pushed.\n\nYour move:\n1. Run `rig` in a new pane\n2. Check the band", true),
    ).toEqual({ body: "Pushed.", steps: ["Run `rig` in a new pane", "Check the band"] }));

  test("no block → undefined", () => {
    expect(splitYourMove("Just a reply.", true)).toBeUndefined();
    expect(splitYourMove("Just a reply.", false)).toBeUndefined();
  });

  test("prose after the list → undefined (not trailing)", () =>
    expect(splitYourMove("Hi\n\nYour move:\n1. One\n\nThanks!", true)).toBeUndefined());

  test("blank lines inside the list are fine", () =>
    expect(splitYourMove("Hi\nYour move:\n1. One\n\n2) Two\n", true)?.steps).toEqual([
      "One",
      "Two",
    ]));

  test("the last marker wins", () =>
    expect(splitYourMove("Your move:\n1. Old\nmore\nYour move:\n1. New", true)).toEqual({
      body: "Your move:\n1. Old\nmore",
      steps: ["New"],
    }));

  test("streaming: marker with no steps yet still hides; final needs a step", () => {
    expect(splitYourMove("Working.\n\nYour move:", false)).toEqual({ body: "Working.", steps: [] });
    expect(splitYourMove("Working.\n\nYour move:", true)).toBeUndefined();
    expect(splitYourMove("Working.\n\nYour move:\n1. Go", false)?.steps).toEqual(["Go"]);
  });

  test("empty steps are dropped", () => {
    expect(splitYourMove("Hi\nYour move:\n1. One\n2. \n3.", true)?.steps).toEqual(["One"]);
    expect(splitYourMove("Hi\nYour move:\n1. ", true)).toBeUndefined();
  });

  test("streaming: a trailing partial list line is pending, not prose", () => {
    expect(splitYourMove("Hi\n\nYour move:\n1", false)).toEqual({ body: "Hi", steps: [] });
    expect(splitYourMove("Hi\n\nYour move:\n1. Go\n2", false)?.steps).toEqual(["Go"]);
    expect(splitYourMove("Hi\n\nYour move:\n1. Go\n2.", false)?.steps).toEqual(["Go"]);
    expect(splitYourMove("Hi\n\nYour move:\n1. Go\n2", true)).toBeUndefined();
    expect(splitYourMove("Hi\n\nYour move:\n1\nmore", false)).toBeUndefined();
  });
});

test("firstCommand", () => {
  expect(firstCommand("Run `rig` then `ls`")).toBe("rig");
  expect(firstCommand("No command")).toBeUndefined();
});

describe("trayOf", () => {
  const reply = "Done.\n\nYour move:\n1. Run `rig`\n2. Look";
  const stateOf = (items: TranscriptItem[]) => ({ ...initialTranscript("s"), items });
  const user: TranscriptItem = { kind: "user", key: "u1", text: "go" };
  const agent: TranscriptItem = { kind: "agent", key: "a1", text: reply };
  const end = (stopReason: string): TranscriptItem => ({ kind: "turn_end", key: "t1", stopReason });

  test("a finished turn gives the tray", () =>
    expect(trayOf(stateOf([user, agent, end("end_turn")]), false)).toEqual({
      key: "a1",
      steps: ["Run `rig`", "Look"],
    }));

  test("busy → undefined", () => expect(trayOf(stateOf([user, agent]), true)).toBeUndefined());

  test("cancelled turn → undefined", () =>
    expect(trayOf(stateOf([user, agent, end("cancelled")]), false)).toBeUndefined());

  test("failed turn → undefined", () =>
    expect(
      trayOf(
        stateOf([
          user,
          agent,
          {
            kind: "failure",
            key: "f1",
            failureKind: "turn_failed",
            message: "x",
            recovery: "none",
          },
        ]),
        false,
      ),
    ).toBeUndefined());

  test("restored replay without turn_end → steps", () =>
    expect(trayOf(stateOf([user, agent]), false)?.steps).toEqual(["Run `rig`", "Look"]));

  test("a new user item with no reply yet → undefined", () =>
    expect(
      trayOf(stateOf([user, agent, end("end_turn"), { ...user, key: "u2" }]), false),
    ).toBeUndefined());

  test("tool and thought items after the reply are skipped", () =>
    expect(
      trayOf(stateOf([user, agent, { kind: "thought", key: "th", text: "hm" }]), false)?.key,
    ).toBe("a1"));

  test("reply without a block → undefined", () =>
    expect(trayOf(stateOf([user, { ...agent, text: "plain" }]), false)).toBeUndefined());
});
