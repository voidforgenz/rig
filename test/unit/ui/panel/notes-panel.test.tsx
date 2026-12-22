import { describe, expect, test } from "bun:test";
import { NOTES_ROWS, notesPreview } from "../../../../src/ui/panel/sections/notes.tsx";
import { mountApp } from "../../../support/ui.tsx";

/** Every section expanded, so bodies are on screen. */
const OPEN = { panelWidth: 58, tickerWidth: 26, collapsed: [] };

const HOUR = 3_600_000;
/** NOTES is the last section: tall enough for every open section above it. */
const TALL = 70;

describe("NOTES section", () => {
  test("with no notes it folds; opened, it says how to add them", async () => {
    const { frame, openSections } = await mountApp({ layout: OPEN, height: TALL });
    expect(await frame()).toMatch(/│ +▸ notes none yet ╱/);
    const screen = await openSections("notes");
    expect(screen).toMatch(/│ +▾ notes [ ╱]/);
    expect(screen).toContain("no notes yet · /notes to add");
  });

  test("sits last, below HEALTH and OBSERVER", async () => {
    const { frameWhere } = await mountApp({
      layout: OPEN,
      height: TALL,
      notes: { text: "- next: APP-98" },
    });
    const rows = (await frameWhere((f) => f.includes("next: APP-98"))).split("\n");
    const band = (name: string) => rows.findIndex((l) => new RegExp(`│ +[▸▾] ${name} `).test(l));
    expect(band("health")).toBeGreaterThan(-1);
    expect(band("observer")).toBeGreaterThan(band("health"));
    expect(band("notes")).toBeGreaterThan(band("observer"));
    expect(rows.slice(band("notes")).join("\n")).toContain("next: APP-98");
  });

  test("shows the first lines as markdown and when the file was last edited", async () => {
    const { frameWhere } = await mountApp({
      layout: OPEN,
      height: TALL,
      now: () => 10 * HOUR,
      notes: { text: "# Where things stand\n\n- shipped APP-105\n", editedAt: 8 * HOUR },
    });
    const screen = await frameWhere((f) => f.includes("shipped APP-105"));
    expect(screen).toContain("Where things stand");
    expect(screen).not.toContain("# Where");
    expect(screen).toContain("shipped APP-105");
    expect(screen).toContain("2h ago");
    expect(screen).not.toContain("no notes yet");
  });

  test("past the row limit it counts the rest", async () => {
    const text = Array.from({ length: NOTES_ROWS + 3 }, (_, i) => `line ${i + 1}`).join("\n");
    // Tall enough for the notes body above the panel's foot.
    const { frameWhere } = await mountApp({ layout: OPEN, height: TALL + 6, notes: { text } });
    const screen = await frameWhere((f) => f.includes(`line ${NOTES_ROWS}`));
    expect(screen).toContain(`line ${NOTES_ROWS}`);
    expect(screen).not.toContain(`line ${NOTES_ROWS + 1}`);
    expect(screen).toContain("+3 more lines");
  });
});

describe("notesPreview", () => {
  test("keeps the markdown up to the sixth non-blank line and counts the rest", () => {
    const text = "\n# a\n\n  \nb\nc\nd\ne\nf\n\ng\nh\n";
    expect(notesPreview(text)).toEqual({ shown: "# a\n\n  \nb\nc\nd\ne\nf", more: 2 });
  });

  test("short notes are shown whole", () => {
    expect(notesPreview("# a\n\n- b\n")).toEqual({ shown: "# a\n\n- b", more: 0 });
  });

  test("empty or whitespace-only notes show nothing", () => {
    expect(notesPreview(" \n\n")).toEqual({ shown: "", more: 0 });
  });
});
