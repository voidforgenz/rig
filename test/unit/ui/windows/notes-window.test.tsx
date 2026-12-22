import { expect, test } from "bun:test";
import { TICKER_DEFAULT_WIDTH } from "../../../../src/persist/layout.ts";
import { mountApp, SID } from "../../../support/ui.tsx";

const settle = () => Bun.sleep(5);

async function openNotes(text = "- shipped APP-105") {
  const app = await mountApp({
    width: 140 + TICKER_DEFAULT_WIDTH,
    // Tall enough for NOTES, the last section, with every section open.
    height: 70,
    layout: { panelWidth: 58, tickerWidth: 26, collapsed: [] },
    notes: { text, editedAt: 1_000 },
  });
  await app.setup.mockInput.typeText("/notes");
  app.setup.mockInput.pressEnter();
  await settle();
  return app;
}

const ctrl = (app: Awaited<ReturnType<typeof openNotes>>, key: string) =>
  app.setup.mockInput.pressKey(key, { ctrl: true });

test("/notes opens the editor on the current notes", async () => {
  const app = await openNotes();
  const f = await app.frame();
  expect(f).toContain("project notes");
  expect(f).toContain("ctrl+s save");
  expect(f.split("- shipped APP-105").length).toBe(3); // the panel and the editor
});

test("enter adds a newline; ctrl+s saves the text and closes", async () => {
  const app = await openNotes("a");
  app.setup.mockInput.pressEnter();
  await app.setup.mockInput.typeText("b");
  ctrl(app, "s");
  await settle();
  expect(app.calls.notesSaves).toEqual(["a\nb"]);
  expect(app.calls.prompts).toEqual([]);
  expect(await app.frame()).not.toContain("project notes");
});

test("esc with nothing changed closes without saving", async () => {
  const app = await openNotes();
  app.pressEsc();
  await settle();
  expect(await app.frame()).not.toContain("project notes");
  expect(app.calls.notesSaves).toEqual([]);
});

test("esc with unsaved changes warns first, and a second esc discards them", async () => {
  const app = await openNotes("a");
  await app.setup.mockInput.typeText("b");
  app.pressEsc();
  await settle();
  let f = await app.frame();
  expect(f).toContain("project notes");
  expect(f).toContain("unsaved · esc again to discard · ctrl+s save");
  app.pressEsc();
  await settle();
  f = await app.frame();
  expect(f).not.toContain("project notes");
  expect(app.calls.notesSaves).toEqual([]);
});

test("a change on disk while editing: the first ctrl+s warns, the second overwrites", async () => {
  const app = await openNotes("a");
  await app.setup.mockInput.typeText("b");
  app.setNotes({ text: "from claude", editedAt: 9_000 });
  await settle();
  expect(await app.frame()).toContain("notes changed on disk · ctrl+r load theirs");
  ctrl(app, "s");
  await settle();
  expect(app.calls.notesSaves).toEqual([]);
  expect(await app.frame()).toContain(
    "notes changed on disk · ctrl+s again to overwrite · ctrl+r load theirs",
  );
  ctrl(app, "s");
  await settle();
  expect(app.calls.notesSaves).toEqual(["ab"]);
});

test("ctrl+r loads the notes from disk into the editor", async () => {
  const app = await openNotes("a");
  await app.setup.mockInput.typeText("b");
  app.setNotes({ text: "from claude", editedAt: 9_000 });
  await settle();
  ctrl(app, "r");
  await settle();
  expect(await app.frame()).not.toContain("notes changed on disk");
  ctrl(app, "s");
  await settle();
  expect(app.calls.notesSaves).toEqual(["from claude"]);
});

test("/notes is listed with Rig's commands", async () => {
  const app = await mountApp();
  await app.setup.mockInput.typeText("/not");
  await settle();
  expect(await app.frame()).toContain("Edit this project's notes");
});

test("ctrl+e in the notes editor is end-of-line and does not toggle the thread", async () => {
  const app = await mountApp({
    width: 140 + TICKER_DEFAULT_WIDTH,
    height: 70,
    layout: { panelWidth: 58, tickerWidth: 26, collapsed: [] },
    notes: { text: "", editedAt: 1_000 },
    events: [
      {
        type: "tool_call",
        sessionId: SID,
        toolCallId: "t1",
        title: "Bash ls",
        toolName: "Bash",
        kind: "execute",
        status: "completed",
        content: [{ type: "text", text: "BODYMARK" }],
      },
    ],
  });
  await app.setup.mockInput.typeText("/notes");
  app.setup.mockInput.pressEnter();
  await settle();
  await app.setup.mockInput.typeText("abc");
  ctrl(app, "a");
  ctrl(app, "e");
  await app.setup.mockInput.typeText("X");
  expect(await app.frame()).not.toContain("BODYMARK");
  ctrl(app, "s");
  await settle();
  expect(app.calls.notesSaves).toEqual(["abcX"]);
});

test("/notes again while the editor is open keeps the unsaved text and focuses it", async () => {
  const app = await openNotes("a");
  await app.setup.mockInput.typeText("bc");
  app.setup.mockInput.pressTab();
  await settle();
  await app.setup.mockInput.typeText("/notes");
  app.setup.mockInput.pressEnter();
  await settle();
  await app.setup.mockInput.typeText("d");
  ctrl(app, "s");
  await settle();
  expect(app.calls.notesSaves).toEqual(["abcd"]);
});
