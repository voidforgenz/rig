import { describe, expect, test } from "bun:test";
import type { GitStatus } from "../../../src/git/status.ts";
import { mountApp, SID } from "../../support/ui.tsx";

const RECOVERED = "Redacted mode's saved state couldn't be read, so it is on with Default.";
const prompt = (text: string) => ({ type: "user_prompt" as const, sessionId: SID, text });

describe("redacted mode in the app", () => {
  test("off shows prose as written; on masks it", async () => {
    const off = await mountApp({ events: [prompt("ask tess about it")] });
    expect(await off.frame()).toContain("ask tess about it");
    off.setup.renderer.destroy();

    const on = await mountApp({
      events: [prompt("ask tess about it")],
      redact: { initial: { on: true, switches: ["me"] } },
    });
    const f = await on.frame();
    expect(f).toContain("ask ████ about it");
    expect(f).not.toContain("tess");
    expect(on.savedRedact).toEqual([]);
  });

  test("the branch, other tabs' session ids and tool paths join the dictionary", async () => {
    const git: GitStatus = {
      branch: "zebra-stripes",
      detached: false,
      files: 0,
      added: 0,
      deleted: 0,
    };
    const app = await mountApp({
      git,
      width: 160,
      redact: { initial: { on: true, switches: ["me", "project", "work"] } },
      events: [
        {
          type: "tool_call",
          sessionId: SID,
          toolCallId: "t1",
          title: "Read",
          status: "completed",
          rawInput: { file_path: "/tmp/Quaggafile" },
        },
        prompt("see zebra-stripes, Quaggafile, okapi42x."),
      ],
    });
    app.addTab("t2", "okapi42x");
    app.tabs.select("t1");
    const f = await app.frame();
    expect(f).toContain("see █████████████, ██████████, ████████.");
    expect(f).not.toContain("zebra-stripes,");
    expect(f).not.toContain("Quaggafile,");
    expect(f).not.toContain("okapi42x.");
  });

  test("a click on a masked link opens the real url", async () => {
    const app = await mountApp({
      redact: { initial: { on: true, switches: ["me"] } },
      events: [
        {
          type: "message_chunk",
          sessionId: SID,
          role: "agent",
          text: "See [ask tess](https://claude.ai/artifact/T) and https://github.com/tess/rig now",
        },
      ],
    });
    app.setup.renderer.copyToClipboardOSC52 = () => true;
    const f = await app.frameWhere((frame) => frame.includes("github"));
    expect(f).toContain("github.com/████/rig");
    const at = (text: string) => {
      const lines = f.split("\n");
      const y = lines.findIndex((l) => l.includes(text));
      return { x: (lines[y] as string).indexOf(text) + 1, y };
    };
    const label = at("ask ████");
    await app.setup.mockMouse.click(label.x, label.y);
    const bare = at("github");
    await app.setup.mockMouse.click(bare.x, bare.y);
    expect(app.calls.urls).toEqual(["https://claude.ai/artifact/T", "https://github.com/tess/rig"]);
  });

  test("two links that mask alike: a click opens neither", async () => {
    const app = await mountApp({
      redact: { initial: { on: true, switches: ["me"] } },
      events: [
        {
          type: "message_chunk",
          sessionId: SID,
          role: "agent",
          // Two different session UUIDs mask to the same bars.
          text:
            "One https://g.io/0f0f0f0f-1111-2222-3333-444444444444\n\n" +
            "Two https://g.io/9a9a9a9a-5555-6666-7777-888888888888",
        },
      ],
    });
    app.setup.renderer.copyToClipboardOSC52 = () => true;
    const f = await app.frameWhere((frame) => frame.includes("Two"));
    const lines = f.split("\n");
    for (const word of ["One", "Two"]) {
      const y = lines.findIndex((l) => l.includes(`${word} https`));
      const x = (lines[y] as string).indexOf("g.io") + 1;
      await app.setup.mockMouse.click(x, y);
    }
    expect(app.calls.urls).toEqual([]);
  });

  test("a recovered state says so once, in the active tab", async () => {
    const app = await mountApp({
      redact: { initial: { on: true, switches: ["me"] }, recovered: true },
    });
    await app.frame();
    expect(app.calls.notices).toEqual([RECOVERED]);
  });

  test("a readable state adds no notice", async () => {
    const app = await mountApp();
    await app.frame();
    expect(app.calls.notices).toEqual([]);
  });
});
