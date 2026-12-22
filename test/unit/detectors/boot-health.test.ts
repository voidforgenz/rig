import { describe, expect, test } from "bun:test";
import { type BootInput, bootChecks } from "../../../src/detectors/boot-health.ts";

const NOW = 10_000_000;
const base: BootInput = {
  session: { status: "ready", model: "Opus 5.5" },
  limits: { week: { percent: 12 }, models: [], available: true },
  configWarnings: 0,
  branch: "feat/search",
  runner: { phase: "ready", baseUrl: "http://127.0.0.1:1", key: "k" },
  notes: { text: "x", editedAt: NOW - 2 * 3_600_000 },
  now: NOW,
};
const check = (over: Partial<BootInput>, id: string) =>
  bootChecks({ ...base, ...over }).find((c) => c.id === id);

describe("bootChecks", () => {
  test("six checks in a fixed order, all ok when everything is up", () => {
    const checks = bootChecks(base);
    expect(checks.map((c) => c.id)).toEqual([
      "claude",
      "account",
      "config",
      "git",
      "observer",
      "notes",
    ]);
    expect(checks.every((c) => c.status === "ok")).toBe(true);
    expect(checks.map((c) => c.detail)).toEqual([
      "Opus 5.5",
      "plan limits read",
      "config.toml clean",
      "feat/search",
      "model server ready",
      "edited 2h ago",
    ]);
  });

  test("claude: starting is pending, a failed start fails with its reason", () => {
    expect(check({ session: { status: "starting" } }, "claude")).toEqual({
      id: "claude",
      status: "pending",
      detail: "starting",
    });
    expect(
      check({ session: { status: "failed", failure: "Claude login needed." } }, "claude"),
    ).toEqual({ id: "claude", status: "fail", detail: "Claude login needed." });
    expect(check({ session: { status: "ready" } }, "claude")?.detail).toBe("ready");
  });

  test("account: pending until limits answer; an API key is fine", () => {
    expect(check({ limits: undefined }, "account")).toMatchObject({
      status: "pending",
      detail: "reading limits",
    });
    expect(check({ limits: { models: [], available: false } }, "account")).toMatchObject({
      status: "ok",
      detail: "api key, no plan limits",
    });
  });

  test("config: warnings are counted", () => {
    expect(check({ configWarnings: 1 }, "config")).toMatchObject({
      status: "warn",
      detail: "1 warning in config.toml",
    });
    expect(check({ configWarnings: 2 }, "config")?.detail).toBe("2 warnings in config.toml");
  });

  test("config: an ignored project config warns that it is not trusted", () => {
    expect(check({ projectConfigUntrusted: true }, "config")).toMatchObject({
      status: "warn",
      detail: "project config not trusted",
    });
    expect(check({ projectConfigUntrusted: true, configWarnings: 2 }, "config")).toMatchObject({
      status: "warn",
      detail: "project config not trusted",
    });
    expect(check({ projectConfigUntrusted: false }, "config")?.detail).toBe("config.toml clean");
  });

  test("git: outside a repo is said, not flagged", () => {
    expect(check({ branch: undefined }, "git")).toMatchObject({
      status: "ok",
      detail: "not a git repo",
    });
  });

  test("observer: each runner phase", () => {
    expect(check({ runner: undefined }, "observer")).toMatchObject({ status: "ok", detail: "off" });
    expect(check({ runner: { phase: "starting" } }, "observer")).toMatchObject({
      status: "pending",
      detail: "starting",
    });
    expect(
      check({ runner: { phase: "downloading", what: "Tiny", percent: 34 } }, "observer"),
    ).toMatchObject({ status: "pending", detail: "downloading Tiny 34%" });
    expect(
      check({ runner: { phase: "stopped", reason: "port in use" } }, "observer"),
    ).toMatchObject({ status: "fail", detail: "stopped: port in use" });
  });

  test("notes: none yet is fine", () => {
    expect(check({ notes: { text: "" } }, "notes")).toMatchObject({
      status: "ok",
      detail: "none yet · /notes",
    });
  });
});
