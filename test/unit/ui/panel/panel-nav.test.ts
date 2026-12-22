import { describe, expect, test } from "bun:test";
import { type PanelTarget, panelNav, SECTION_ORDER } from "../../../../src/ui/panel/nav.ts";

const riskTarget: PanelTarget = {
  id: "risk:destructive",
  sessionId: "m",
  anchor: "t1",
  section: "risk",
};
const assumptionTarget: PanelTarget = {
  id: "assumption:a1",
  sessionId: "m",
  anchor: "msg_1",
  section: "assumptions",
};

describe("panel navigation", () => {
  test("titles in section order, rows only under expanded sections", () => {
    const nav = panelNav(
      ["changes", "risk", "assumptions"],
      ["assumptions"],
      [riskTarget, assumptionTarget],
    );
    expect(nav.map((n) => n.id)).toEqual([
      "title:changes",
      "title:risk",
      riskTarget.id,
      "title:assumptions",
    ]);
  });

  test("a fold row follows its section's rows, and leaves with them when collapsed", () => {
    const fold = { section: "assumptions" as const, id: "fold:assumptions" };
    expect(panelNav(["assumptions"], [], [assumptionTarget], [fold]).map((n) => n.id)).toEqual([
      "title:assumptions",
      assumptionTarget.id,
      "fold:assumptions",
    ]);
    expect(panelNav(["assumptions"], ["assumptions"], [assumptionTarget], [fold])).toHaveLength(1);
    expect(panelNav(["assumptions"], [], [], [fold])[1]).toEqual({
      kind: "fold",
      section: "assumptions",
      id: "fold:assumptions",
    });
  });

  test("a row entry carries its target", () => {
    const nav = panelNav(["risk"], [], [riskTarget]);
    expect(nav[1]).toEqual({ kind: "row", target: riskTarget, id: riskTarget.id });
  });

  test("section order", () => {
    expect(SECTION_ORDER).toEqual([
      "waiting",
      "health",
      "changes",
      "earlier",
      "risk",
      "agents",
      "assumptions",
      "observer",
      "notes",
    ]);
  });
});
