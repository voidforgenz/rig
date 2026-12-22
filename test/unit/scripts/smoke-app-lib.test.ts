import { expect, test } from "bun:test";
import { createScreen } from "../../../scripts/smoke-app-lib.ts";

test("the screen is put together from the cells that changed", () => {
  const screen = createScreen(20, 3);
  screen.write("\x1b[2J\x1b[2;3H\x1b[1mold text\x1b[0m\x1b[?25l");
  expect(screen.text()).toBe("\n  old text\n");
  // Only what differs is sent, and a sequence may be cut in two.
  screen.write("\x1b[2;3Hnew\x1b[");
  screen.write("1;1Htop");
  expect(screen.text()).toBe("top\n  new text\n");
  screen.write("\x1b]0;a title\x07\x1b[3;1Hend");
  expect(screen.text()).toBe("top\n  new text\nend");
});
