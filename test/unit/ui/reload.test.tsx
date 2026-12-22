import { expect, test } from "bun:test";
import { mountApp, SID } from "../../support/ui.tsx";

const settle = () => Bun.sleep(5);

test("/reload on an idle Rig reloads at once", async () => {
  const app = await mountApp();
  await app.setup.mockInput.typeText("/reload");
  app.setup.mockInput.pressEnter();
  await settle();
  expect(app.calls.reloads).toBe(1);
  expect(app.calls.prompts).toEqual([]);
});

test("/reload while a turn runs asks first; n keeps going, y reloads", async () => {
  const app = await mountApp();
  app.log.append({ type: "user_prompt", sessionId: SID, text: "go" });
  await app.setup.mockInput.typeText("/reload");
  app.setup.mockInput.pressEnter();
  await settle();
  let f = await app.frame();
  expect(f).toContain("reload rig");
  expect(f).toContain("A turn is running and will be cancelled.");
  expect(f).toContain("y reload · n keep");
  await app.setup.mockInput.typeText("n");
  await settle();
  f = await app.frame();
  expect(f).not.toContain("reload rig");
  expect(app.calls.reloads).toBe(0);
  await app.setup.mockInput.typeText("/reload");
  app.setup.mockInput.pressEnter();
  await settle();
  await app.setup.mockInput.typeText("y");
  await settle();
  expect(app.calls.reloads).toBe(1);
});

test("when Rig's code changes, the input hint says so", async () => {
  const app = await mountApp({ rigUpdated: true });
  expect(await app.frame()).toContain("Rig updated · /reload to apply");
});

test("/reload is listed with Rig's commands", async () => {
  const app = await mountApp();
  await app.setup.mockInput.typeText("/rel");
  await settle();
  expect(await app.frame()).toContain("/reload");
});
