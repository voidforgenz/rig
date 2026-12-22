import { expect, test } from "bun:test";
import {
  LOCAL_MODELS_NOTE,
  localModelsAvailable,
  OBSERVER_NOTE,
} from "../../../src/platform/local-models.ts";

test("local models run on a Mac only: the pinned server is a Mac build", () => {
  expect(localModelsAvailable("darwin")).toBe(true);
  expect(localModelsAvailable("linux")).toBe(false);
  expect(localModelsAvailable("win32")).toBe(false);
});

test("the notes name the Mac, not the platform they show on", () => {
  expect(LOCAL_MODELS_NOTE).toBe("Local models are only available on a Mac for now.");
  expect(OBSERVER_NOTE).toBe("The observer is only available on a Mac for now.");
});
