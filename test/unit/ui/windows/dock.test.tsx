import { describe, expect, test } from "bun:test";
import { GUTTER, TEXT } from "../../../../src/ui/theme/spacing.ts";
import { mountApp, permission, SID } from "../../../support/ui.tsx";

describe("docked permission window", () => {
  test("a title band, a command row and key buttons, with no outline", async () => {
    const { log, frame } = await mountApp();
    log.append(permission());
    const lines = (await frame()).split("\n");
    const band = lines.findIndex((l) =>
      new RegExp(`^ {${GUTTER + 1}}! {2}permission · Bash`).test(l),
    );
    expect(band).toBeGreaterThan(-1);
    expect(lines[band]).toContain("1 of 1");
    expect(lines.some((l) => /^ *\$ pnpm prisma migrate dev/.test(l))).toBe(true);
    const buttons = lines.find((l) => l.includes(" a  Allow once "));
    expect(buttons).toContain(" a  Allow once ");
    expect(buttons?.indexOf(" d  Deny ")).toBeGreaterThan(buttons?.indexOf(" a  Allow once ") ?? 0);
    const dock = lines.slice(band - 1, lines.findIndex((l) => l.includes("Ask Claude")) - 1);
    for (const row of dock) {
      expect(row).not.toMatch(/[┌└╭╰]/);
      expect(row.startsWith("│")).toBe(false);
    }
  });

  test("a tool that is not a shell shows its title with no $ prompt", async () => {
    const { log, frame } = await mountApp();
    log.append({
      type: "permission_request",
      sessionId: SID,
      toolCallId: "r1",
      title: "Read src/app.ts",
      toolName: "Read",
      toolKind: "read",
      content: [],
      isPlanApproval: false,
      options: [{ optionId: "allow-once", name: "Allow once", kind: "allow_once" }],
    });
    const lines = (await frame()).split("\n");
    expect(lines.some((l) => new RegExp(`^ {${TEXT}}Read src/app\\.ts`).test(l))).toBe(true);
    expect(lines.some((l) => l.includes("$ Read"))).toBe(false);
  });

  test("clicking a key button picks its option", async () => {
    const { setup, log, calls, frame } = await mountApp();
    log.append(permission());
    const lines = (await frame()).split("\n");
    const y = lines.findIndex((l) => l.includes(" d  Deny "));
    await setup.mockMouse.click((lines[y] as string).indexOf(" d  Deny ") + 2, y);
    expect(calls.permissions).toEqual([["tc1", "reject"]]);
  });

  test("focused, a permission has no footer row", async () => {
    const { log, frame } = await mountApp();
    log.append(permission());
    const lines = (await frame()).split("\n");
    const buttons = lines.findIndex((l) => l.includes(" a  Allow once "));
    expect(lines[buttons + 1]?.trim().startsWith("│") || lines[buttons + 1]?.trim() === "").toBe(
      true,
    );
    expect(lines.join("\n")).not.toContain("esc back to input");
    expect(lines.join("\n")).not.toContain("tab to answer");
  });
});

describe("docked question window", () => {
  test("wears a ? chip on the band", async () => {
    const { log, frame } = await mountApp();
    log.append({
      type: "question",
      sessionId: SID,
      toolCallId: "q1",
      message: "Which database?",
      questions: [
        {
          fieldId: "question_0",
          header: "DB",
          text: "Which database?",
          multiSelect: false,
          choices: [{ value: "SQLite", label: "SQLite" }],
          customFieldId: "question_0_custom",
        },
      ],
    });
    expect(await frame()).toMatch(new RegExp(`^ {${GUTTER + 1}}\\? {2}question · DB`, "m"));
  });

  /** A question taller than the window once pushed its options off screen. */
  const LONG = Array.from({ length: 40 }, (_, i) => `Plan line ${i + 1} of the release.`).join(
    "\n",
  );
  const longQuestion = {
    type: "question" as const,
    sessionId: SID,
    toolCallId: "q2",
    message: LONG,
    questions: [
      {
        fieldId: "question_0",
        header: "Core release",
        text: LONG,
        multiSelect: false,
        choices: [
          { value: "go", label: "Ship it" },
          { value: "wait", label: "Hold off" },
        ],
        customFieldId: "question_0_custom",
      },
    ],
  };
  const PAGE_DOWN = "\u001B[6~";
  /** The docked window's left column: from its title band to the input. */
  const dockOf = (f: string) => {
    const lines = f.split("\n");
    const band = lines.findIndex((l) => l.includes("question ·"));
    const input = lines.findIndex((l) => l.includes("Ask Claude"));
    return lines
      .slice(band, input)
      .map((l) => l.split("│")[0])
      .join("\n");
  };

  test("a long question keeps its options and keys on screen, and says it scrolls", async () => {
    const { log, frameWhere } = await mountApp({ height: 40 });
    log.append(longQuestion);
    // The hint follows the text's first layout, a frame later.
    const f = dockOf(await frameWhere((frame) => frame.includes("pgup/pgdn")));
    expect(f).toContain("Plan line 1 of the release.");
    expect(f).not.toContain("Plan line 40 of the release.");
    expect(f).toContain("1. Ship it");
    expect(f).toContain("2. Hold off");
    expect(f).toContain("enter confirm");
    expect(f).toContain("pgup/pgdn scroll");
  });

  test("page down scrolls the question; arrows still move between options", async () => {
    const { setup, log, frame, calls } = await mountApp({ height: 40 });
    log.append(longQuestion);
    await frame();
    for (let i = 0; i < 6; i++) setup.mockInput.pressKey(PAGE_DOWN);
    const f = dockOf(await frame());
    expect(f).toContain("Plan line 40 of the release.");
    expect(f).toContain("1. Ship it");
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    await frame();
    expect(calls.answers[0]?.[1]).toEqual({ action: "accept", content: { question_0: "wait" } });
  });

  /** Enter after typing Other text wiped the box. */
  const multiOther = {
    type: "question" as const,
    sessionId: SID,
    toolCallId: "q3",
    message: "Which looked wrong?",
    questions: [
      {
        fieldId: "question_0",
        header: "Forks",
        text: "Which looked wrong?",
        multiSelect: true,
        choices: [
          { value: "grid", label: "Grid widths" },
          { value: "fork", label: "Fork in resume" },
        ],
        customFieldId: "question_0_custom",
      },
    ],
  };

  test("Other text stays on its row, ticked, after Enter closes the line", async () => {
    const { setup, log, frame, frameWhere } = await mountApp({ height: 40 });
    log.append(multiOther);
    await frame();
    setup.mockInput.pressKey("3");
    await frameWhere((f) => f.includes("Type your answer"));
    await setup.mockInput.typeText("all good");
    setup.mockInput.pressEnter();
    const f = dockOf(await frameWhere((f) => !f.includes("Type your answer")));
    expect(f).toContain("3. [x] Other: all good");
  });

  test("reopening Other keeps the text typed before", async () => {
    const { setup, log, frame, frameWhere, calls } = await mountApp({ height: 40 });
    log.append(multiOther);
    await frame();
    setup.mockInput.pressKey("3");
    await frameWhere((f) => f.includes("Type your answer"));
    await setup.mockInput.typeText("all good");
    setup.mockInput.pressEnter();
    await frameWhere((f) => f.includes("Other: all good"));
    setup.mockInput.pressKey("3");
    await frame();
    await setup.mockInput.typeText("!");
    setup.mockInput.pressEnter();
    await frameWhere((f) => f.includes("Other: all good!"));
    setup.mockInput.pressEnter();
    await frame();
    expect(calls.answers[0]?.[1]).toEqual({
      action: "accept",
      content: { question_0_custom: "all good!" },
    });
  });

  /** Several questions are tabs, with a review before sending. */
  const twoQuestions = {
    type: "question" as const,
    sessionId: SID,
    toolCallId: "q4",
    message: "Two things",
    questions: [
      {
        fieldId: "question_0",
        header: "DB",
        text: "Which database?",
        multiSelect: false,
        choices: [
          { value: "Postgres", label: "Postgres" },
          { value: "SQLite", label: "SQLite" },
        ],
        customFieldId: "question_0_custom",
      },
      {
        fieldId: "question_1",
        header: "Extras",
        text: "Which extras?",
        multiSelect: true,
        choices: [
          { value: "Redis", label: "Redis" },
          { value: "Kafka", label: "Kafka" },
        ],
        customFieldId: "question_1_custom",
      },
    ],
  };

  test("several questions show a tab row; the band names the current one", async () => {
    const { setup, log, frame } = await mountApp({ height: 40 });
    log.append(twoQuestions);
    let f = dockOf(await frame());
    expect(f).toMatch(/question · DB/);
    expect(f).toMatch(/DB +Extras +Submit/);
    expect(f).toContain("←→ question");
    setup.mockInput.pressKey("2");
    f = dockOf(await frame());
    expect(f).toMatch(/question · Extras/);
    expect(f).toMatch(/✓ DB +Extras +Submit/);
    expect(f).toContain("Which extras?");
  });

  test("the band counts questions, not requests, on a form with tabs", async () => {
    const { setup, log, frame } = await mountApp({ height: 40 });
    log.append(twoQuestions);
    expect(dockOf(await frame())).toContain("1 of 2");
    setup.mockInput.pressKey("2");
    expect(dockOf(await frame())).toContain("2 of 2");
    setup.mockInput.pressEnter();
    const f = dockOf(await frame());
    expect(f).toMatch(/review +esc back/);
    expect(f).not.toMatch(/\d of \d/);
  });

  test("the review shows Send and Decline as key buttons; clicking Send sends", async () => {
    const { setup, log, frame, calls } = await mountApp({ height: 40 });
    log.append(twoQuestions);
    await frame();
    setup.mockInput.pressKey("2");
    await frame();
    setup.mockInput.pressEnter();
    const lines = (await frame()).split("\n");
    const y = lines.findIndex((l) => l.includes(" ↵  Send answers "));
    expect(y).toBeGreaterThan(-1);
    expect(lines[y]).toContain(" x  Decline ");
    await setup.mockMouse.click((lines[y] as string).indexOf(" ↵  Send answers ") + 2, y);
    expect(calls.answers[0]?.[1]).toEqual({ action: "accept", content: { question_0: "SQLite" } });
  });

  test("clicking Decline on the review declines the form", async () => {
    const { setup, log, frame, calls } = await mountApp({ height: 40 });
    log.append(twoQuestions);
    await frame();
    setup.mockInput.pressKey("2");
    await frame();
    setup.mockInput.pressEnter();
    const lines = (await frame()).split("\n");
    const y = lines.findIndex((l) => l.includes(" x  Decline "));
    await setup.mockMouse.click((lines[y] as string).indexOf(" x  Decline ") + 2, y);
    expect(calls.answers[0]?.[1]).toEqual({ action: "decline" });
  });

  test("left goes back to an answered question with its pick kept", async () => {
    const { setup, log, frame } = await mountApp({ height: 40 });
    log.append(twoQuestions);
    await frame();
    setup.mockInput.pressKey("2");
    await frame();
    setup.mockInput.pressArrow("left");
    const f = dockOf(await frame());
    expect(f).toContain("Which database?");
    expect(f).toContain("› 2. SQLite");
  });

  test("the review lists each answer and Enter sends them", async () => {
    const { setup, log, frame, calls } = await mountApp({ height: 40 });
    log.append(twoQuestions);
    await frame();
    setup.mockInput.pressKey("2");
    await frame();
    setup.mockInput.pressEnter();
    const f = dockOf(await frame());
    expect(f).toMatch(/question · review/);
    expect(f).toMatch(/DB +SQLite/);
    expect(f).toMatch(/Extras +no answer/);
    expect(f).toContain("enter send");
    expect(calls.answers).toEqual([]);
    setup.mockInput.pressEnter();
    await frame();
    expect(calls.answers[0]?.[1]).toEqual({ action: "accept", content: { question_0: "SQLite" } });
  });

  test("moving to another question scrolls its text back to the top", async () => {
    const { setup, log, frame } = await mountApp({ height: 40 });
    log.append({
      ...twoQuestions,
      questions: twoQuestions.questions.map((q) => ({ ...q, text: `${q.header}\n${LONG}` })),
    });
    await frame();
    for (let i = 0; i < 6; i++) setup.mockInput.pressKey(PAGE_DOWN);
    expect(dockOf(await frame())).not.toContain("Plan line 1 of the release.");
    setup.mockInput.pressArrow("right");
    const f = dockOf(await frame());
    expect(f).toMatch(/question · Extras/);
    expect(f).toContain("Plan line 1 of the release.");
  });

  test("a short question has no scroll hint", async () => {
    const { log, frame } = await mountApp({ height: 40 });
    log.append({
      ...longQuestion,
      message: "Ship?",
      questions: [{ ...longQuestion.questions[0], text: "Ship?" }],
    } as typeof longQuestion);
    const f = await frame();
    expect(f).toContain("1. Ship it");
    expect(f).not.toContain("pgup/pgdn scroll");
  });
});
