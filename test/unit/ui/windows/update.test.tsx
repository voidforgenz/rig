import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSignal } from "solid-js";
import { VERSION } from "../../../../src/platform/version.ts";
import type { UpdateProgress, UpdateStatus } from "../../../../src/update/updater.ts";
import { mountApp, SID } from "../../../support/ui.tsx";

const settle = () => Bun.sleep(5);

/** The app with an updater the test drives. */
async function withUpdates(first: UpdateStatus = { progress: { phase: "idle" } }, others = 0) {
  const [status, setStatus] = createSignal(first);
  let asked = 0;
  const to = (progress: UpdateProgress) => setStatus((s) => ({ ...s, progress }));
  const app = await mountApp({
    updates: {
      status,
      update: () => {
        asked++;
        to({ phase: "checking" });
      },
      others: () => others,
    },
  });
  const enter = async (text: string) => {
    await app.setup.mockInput.typeText(text);
    app.setup.mockInput.pressEnter();
    await settle();
    return app.frame();
  };
  const show = async (progress: UpdateProgress) => {
    to(progress);
    await settle();
    return app.frame();
  };
  return { ...app, enter, show, asked: () => asked };
}
const READY: UpdateProgress = { phase: "ready", version: "9.9.0" };

test("the hint offers a newer Rig beside the keys, downloaded or not", async () => {
  const ready = await withUpdates({
    progress: { phase: "idle" },
    offer: { version: "9.9.0", ready: true },
  });
  expect(await ready.frame()).toContain("Rig 9.9.0 is ready · /update");
  const out = await withUpdates({
    progress: { phase: "idle" },
    offer: { version: "9.9.0", ready: false },
  });
  expect(await out.frame()).toContain("Rig 9.9.0 is out · /update");
  expect(await (await withUpdates()).frame()).not.toContain("/update");
});

test("/update checks, shows the download and restarts by itself when nothing is running", async () => {
  const app = await withUpdates();
  expect(await app.enter("/update")).toContain("Looking for a newer Rig…");
  expect(app.asked()).toBe(1);
  const progress = { version: "9.9.0", received: 12_000_000, total: 38_400_000 };
  expect(await app.show({ phase: "downloading", ...progress })).toContain(
    "Downloading Rig 9.9.0 · 12 of 38 MB",
  );
  expect(app.calls.reloads).toBe(0);
  expect(await app.show(READY)).not.toContain("update rig");
  expect(app.calls.reloads).toBe(1);
});

test("while a turn runs it asks first", async () => {
  const app = await withUpdates();
  app.log.append({ type: "user_prompt", sessionId: SID, text: "go" });
  await app.enter("/update");
  const f = await app.show(READY);
  expect(f).toContain("Rig 9.9.0 is ready. Restart now?");
  expect(f).toMatch(/A turn is[\s\S]*running and will be cancelled\./);
  expect(f).toContain("y restart · n later");
  await app.setup.mockInput.typeText("n");
  await settle();
  expect(await app.frame()).not.toContain("update rig");
  expect(app.calls.reloads).toBe(0);
  await app.enter("/update");
  await app.show(READY);
  await app.setup.mockInput.typeText("y");
  await settle();
  expect(app.calls.reloads).toBe(1);
});

test("a draft written during the download is not thrown away", async () => {
  const app = await withUpdates();
  await app.enter("/update");
  app.setup.mockInput.pressTab();
  await app.setup.mockInput.typeText("half a thought");
  expect(await app.show(READY)).toContain("Restart now?");
  expect(app.calls.reloads).toBe(0);
});

test("nor is an image attached without any text", async () => {
  const image = join(mkdtempSync(join(tmpdir(), "rig-image-")), "shot.png");
  writeFileSync(image, "png");
  const app = await withUpdates();
  await app.enter("/update");
  app.setup.mockInput.pressTab();
  await app.setup.mockInput.pasteBracketedText(image);
  await settle();
  expect(app.calls.attached).toHaveLength(1);
  expect(await app.show(READY)).toContain("Restart now?");
  expect(app.calls.reloads).toBe(0);
});

test("closing the window keeps Rig running; the hint is left", async () => {
  const app = await withUpdates();
  await app.enter("/update");
  await app.pressEsc();
  expect(await app.frame()).not.toContain("update rig");
  await app.show(READY);
  expect(app.calls.reloads).toBe(0);
});

test("with other Rigs open it says it waits for them", async () => {
  const app = await withUpdates(undefined, 2);
  await app.enter("/update");
  const f = await app.show(READY);
  expect(f).toContain("2 other Rigs are open");
  expect(f).not.toContain("y restart");
  await app.setup.mockInput.typeText("y");
  expect(app.calls.reloads).toBe(0);
});

test("the other ends: newest, failed and by hand", async () => {
  const app = await withUpdates();
  await app.enter("/update");
  expect(await app.show({ phase: "newest" })).toContain(`Rig ${VERSION} is the newest.`);
  const failed = await app.show({ phase: "failed", reason: "the download was cut short" });
  expect(failed).toContain("Couldn't update Rig: the download was cut short.");
  app.setup.mockInput.pressEnter();
  await settle();
  expect(app.asked()).toBe(2);
  const url = "https://github.com/voidforgenz/rig/releases/latest";
  expect(await app.show({ phase: "manual", reason: "Rig can't", url })).toContain(url);
  app.setup.mockInput.pressEnter();
  await settle();
  expect(app.calls.urls).toEqual([url]);
});

test("from source /update says how to update", async () => {
  const app = await mountApp();
  await app.setup.mockInput.typeText("/update");
  app.setup.mockInput.pressEnter();
  await settle();
  expect(app.calls.notices).toEqual([
    "This Rig runs from source: pull the newest code, then /reload.",
  ]);
});
