import { describe, expect, test } from "bun:test";
import { mountApp, PNG_1X1, SID, testImage } from "../../../support/ui.tsx";

const settle = () => Bun.sleep(5);

describe("image attachments in the input", () => {
  test("a pasted image path becomes an attachment, not text", async () => {
    const app = await mountApp();
    await app.setup.mockInput.pasteBracketedText("/tmp/x/Screenshot\\ 1.png");
    await settle();
    const f = await app.frame();
    expect(app.calls.attached).toEqual([["/tmp/x/Screenshot 1.png"]]);
    expect(f).toContain("IMAGES");
    expect(f).toContain("Screenshot 1");
    expect(f).not.toContain("/tmp/x/Screenshot");
  });

  test("pasted text that is not only image paths stays text", async () => {
    const app = await mountApp();
    await app.setup.mockInput.pasteBracketedText("see /tmp/a.png");
    await settle();
    expect(app.calls.attached).toEqual([]);
    expect(await app.frame()).toContain("see /tmp/a.png");
  });

  test("a path that can't be read shows a notice and adds nothing", async () => {
    const app = await mountApp({
      attach: (path) => ({ ok: false, name: path.slice(5), reason: "the file is gone" }),
    });
    await app.setup.mockInput.pasteBracketedText("/tmp/gone.png");
    await settle();
    expect(app.calls.notices).toEqual(["Couldn't attach gone.png: the file is gone."]);
    expect(await app.frame()).not.toContain("IMAGES");
  });

  test("Enter sends the images with the text and clears them", async () => {
    const app = await mountApp();
    await app.setup.mockInput.pasteBracketedText("/tmp/a.png /tmp/b.png");
    await settle();
    await app.setup.mockInput.typeText("what is this");
    app.setup.mockInput.pressEnter();
    await settle();
    expect(app.calls.prompts).toEqual(["what is this"]);
    expect(app.calls.promptImages[0]?.map((a) => a.name)).toEqual(["a.png", "b.png"]);
    expect(await app.frame()).not.toContain("IMAGES");
  });

  test("images alone can be sent", async () => {
    const app = await mountApp();
    await app.setup.mockInput.pasteBracketedText("/tmp/a.png");
    await settle();
    app.setup.mockInput.pressEnter();
    await settle();
    expect(app.calls.prompts).toEqual([""]);
    expect(app.calls.promptImages[0]?.map((a) => a.name)).toEqual(["a.png"]);
  });

  test("a Rig command keeps the attachments for the next prompt", async () => {
    const app = await mountApp();
    await app.setup.mockInput.pasteBracketedText("/tmp/a.png");
    await settle();
    await app.setup.mockInput.typeText("/clear");
    app.setup.mockInput.pressEnter();
    await settle();
    expect(app.calls.clears).toBe(1);
    expect(await app.frame()).toContain("IMAGES");
  });

  test("Backspace on an empty input removes the last attachment", async () => {
    const app = await mountApp();
    await app.setup.mockInput.pasteBracketedText("/tmp/first.png /tmp/second.png");
    await settle();
    app.setup.mockInput.pressBackspace();
    await settle();
    const f = await app.frame();
    expect(f).toContain("first");
    expect(f).not.toContain("second");
  });

  test("Backspace with text deletes text, not attachments", async () => {
    const app = await mountApp();
    await app.setup.mockInput.pasteBracketedText("/tmp/first.png");
    await settle();
    await app.setup.mockInput.typeText("ab");
    app.setup.mockInput.pressBackspace();
    await settle();
    const f = await app.frame();
    expect(f).toContain("first");
    expect(f).toContain("›  a");
  });

  test("Ctrl+V attaches the clipboard's image", async () => {
    const app = await mountApp({ clipboard: testImage("/clip/Pasted image") });
    app.setup.mockInput.pressKey("v", { ctrl: true });
    await settle();
    expect(await app.frame()).toContain("Pasted image");
  });

  test("Ctrl+V with no image on the clipboard does nothing", async () => {
    const app = await mountApp();
    app.setup.mockInput.pressKey("v", { ctrl: true });
    await settle();
    const f = await app.frame();
    expect(f).not.toContain("IMAGES");
    expect(app.calls.notices).toEqual([]);
  });

  test("three or more show the first two and a count of the rest", async () => {
    // Wide enough for the strip at TEXT: three tiles, two gaps and the right gutter.
    const app = await mountApp({
      width: 150,
      layout: { panelWidth: 30, tickerWidth: 20, collapsed: [] },
    });
    await app.setup.mockInput.pasteBracketedText("/tmp/one.png /tmp/two.png /tmp/three.png");
    await settle();
    const f = await app.frame();
    expect(f).toContain("one");
    expect(f).toContain("two");
    expect(f).toContain("+1");
    expect(f).not.toContain("three");
  });
});

describe("keyboard focus on the image strip", () => {
  const STRIP_KEYS = "←→ pick · enter view · x remove · esc back";
  const attach = async (app: Awaited<ReturnType<typeof mountApp>>, paths: string) => {
    await app.setup.mockInput.pasteBracketedText(paths);
    await settle();
  };
  const press = async (fn: () => void) => {
    fn();
    await settle();
  };

  test("each thumbnail sits in a soft (rounded) border", async () => {
    const app = await mountApp();
    expect(await app.frame()).not.toContain("╭");
    await attach(app, "/tmp/one.png");
    expect(await app.frame()).toContain("╭");
  });

  test("↑ on an empty input focuses the strip; Esc goes back to typing", async () => {
    const app = await mountApp();
    await attach(app, "/tmp/one.png");
    await press(() => app.setup.mockInput.pressArrow("up"));
    expect(await app.frame()).toContain(STRIP_KEYS);
    await press(() => app.pressEsc());
    await app.setup.mockInput.typeText("a");
    await settle();
    const f = await app.frame();
    expect(f).not.toContain(STRIP_KEYS);
    expect(f).toContain("›  a");
  });

  test("↑ with text in the input leaves the strip alone", async () => {
    const app = await mountApp();
    await attach(app, "/tmp/one.png");
    await app.setup.mockInput.typeText("hi");
    await press(() => app.setup.mockInput.pressArrow("up"));
    expect(await app.frame()).not.toContain(STRIP_KEYS);
  });

  test("Tab focuses the strip and ↓ goes back to typing", async () => {
    const app = await mountApp();
    await attach(app, "/tmp/one.png");
    await press(() => app.setup.mockInput.pressTab());
    expect(await app.frame()).toContain(STRIP_KEYS);
    await press(() => app.setup.mockInput.pressArrow("down"));
    expect(await app.frame()).not.toContain(STRIP_KEYS);
  });

  test("→ then Enter opens the highlighted image; closing returns to the strip", async () => {
    const app = await mountApp();
    await attach(app, "/tmp/one.png /tmp/two.png");
    await press(() => app.setup.mockInput.pressArrow("up"));
    await press(() => app.setup.mockInput.pressArrow("right"));
    await press(() => app.setup.mockInput.pressEnter());
    let f = await app.frame();
    expect(f).toContain("preview · 2 of 2 · two.png");
    expect(f).not.toContain("IMAGES");
    await press(() => app.pressEsc());
    f = await app.frame();
    expect(f).not.toContain("preview");
    expect(f).toContain(STRIP_KEYS);
  });

  test("Enter on the +N card opens the third image", async () => {
    const app = await mountApp();
    await attach(app, "/tmp/one.png /tmp/two.png /tmp/three.png");
    await press(() => app.setup.mockInput.pressArrow("up"));
    await press(() => app.setup.mockInput.pressArrow("left"));
    await press(() => app.setup.mockInput.pressEnter());
    expect(await app.frame()).toContain("preview · 3 of 3 · three.png");
  });

  test("x removes the highlighted image; removing the last goes back to typing", async () => {
    const app = await mountApp();
    await attach(app, "/tmp/one.png /tmp/two.png");
    await press(() => app.setup.mockInput.pressArrow("up"));
    await press(() => app.setup.mockInput.pressKey("x"));
    let f = await app.frame();
    expect(f).not.toContain("one.png");
    expect(f).toContain("two");
    expect(f).toContain(STRIP_KEYS);
    await press(() => app.setup.mockInput.pressKey("x"));
    f = await app.frame();
    expect(f).not.toContain("IMAGES");
    await app.setup.mockInput.typeText("a");
    await settle();
    expect(await app.frame()).toContain("›  a");
  });

  test("the preview stays usable on a minimum-size terminal", async () => {
    const app = await mountApp({ width: 80, height: 24 });
    await attach(app, "/tmp/one.png");
    await press(() => app.setup.mockInput.pressArrow("up"));
    await press(() => app.setup.mockInput.pressEnter());
    const f = await app.frame();
    expect(f).toContain("preview · 1 of 1");
    expect(f).toContain("esc back");
    expect(f).toContain("›");
  });
});

describe("image preview window", () => {
  const clickText = async (app: Awaited<ReturnType<typeof mountApp>>, needle: string) => {
    const lines = (await app.frame()).split("\n");
    const y = lines.findIndex((l) => l.includes(needle));
    const x = lines[y]?.indexOf(needle) ?? -1;
    expect(y).toBeGreaterThanOrEqual(0);
    await app.setup.mockMouse.click(x, y);
    await settle();
  };

  test("clicking a thumbnail opens the preview; arrows step; Esc closes", async () => {
    const app = await mountApp();
    await app.setup.mockInput.pasteBracketedText("/tmp/one.png /tmp/two.png");
    await settle();
    await clickText(app, "two.png");
    let f = await app.frame();
    expect(f).toContain("preview · 2 of 2 · two.png · 2576×1610");
    expect(f).toContain("←→ step · x remove");
    app.setup.mockInput.pressArrow("right");
    await settle();
    expect(await app.frame()).toContain("preview · 1 of 2 · one.png");
    app.pressEsc();
    await settle();
    f = await app.frame();
    expect(f).not.toContain("preview");
    expect(f).toContain("two");
  });

  test("x removes the shown attachment and closes when none are left", async () => {
    const app = await mountApp();
    await app.setup.mockInput.pasteBracketedText("/tmp/only.png");
    await settle();
    await clickText(app, "only.png");
    app.setup.mockInput.pressKey("x");
    await settle();
    const f = await app.frame();
    expect(f).not.toContain("preview");
    expect(f).not.toContain("IMAGES");
  });

  test("a sent image shows as a chip under its prompt and opens without remove", async () => {
    const ref = { id: "s1", name: "sent.png", mimeType: "image/png", width: 40, height: 30 };
    const app = await mountApp({
      events: [{ type: "user_prompt", sessionId: SID, text: "look at this", images: [ref] }],
      images: { s1: { ...ref, data: PNG_1X1 } },
    });
    expect(await app.frame()).toContain("▣ sent.png · 40×30");
    await clickText(app, "▣ sent.png");
    const f = await app.frame();
    expect(f).toContain("preview · 1 of 1 · sent.png · 40×30");
    expect(f).toContain("←→ step");
    expect(f).not.toContain("x remove");
  });

  test("a sent image whose bytes are gone says so", async () => {
    const ref = { id: "s9", name: "lost.png", mimeType: "image/png", width: 4, height: 3 };
    const app = await mountApp({
      events: [{ type: "user_prompt", sessionId: SID, text: "hi", images: [ref] }],
    });
    await clickText(app, "▣ lost.png");
    expect(await app.frame()).toContain("This image isn't available in this tab.");
  });
});

test("testImage names the attachment after the file", () => {
  expect(testImage("/a/b.png")).toMatchObject({ ok: true, attachment: { name: "b.png" } });
});
