import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { noteRunning, takeLock, writeRecord } from "../../../src/update/folder.ts";
import type { UpdateMode } from "../../../src/update/mode.ts";
import { testSource, type UpdateSource } from "../../../src/update/source.ts";
import { createUpdater, type Updater, type UpdateStatus } from "../../../src/update/updater.ts";
import { fakeApp, newHome, putStaged, releaseServer, stopServers } from "../../support/update.ts";

const updaters: Updater[] = [];
afterEach(() => {
  for (const u of updaters.splice(0)) u.stop();
  stopServers();
});

function run(
  source: UpdateSource,
  mode: UpdateMode = "auto",
  more: { home?: string; exe?: string } = {},
) {
  const home = more.home ?? realpathSync(newHome());
  const exe = more.exe ?? join(home, "rig");
  if (!more.exe) writeFileSync(exe, fakeApp("1.1.0"), { mode: 0o755 });
  const seen: UpdateStatus[] = [];
  const logs: string[] = [];
  const updater = createUpdater({
    home,
    current: "1.1.0",
    mode,
    source,
    exe,
    onChange: (s) => void seen.push(s),
    log: (m) => void logs.push(m),
    lockPollMs: 5,
  });
  updaters.push(updater);
  const until = async (phase: string) => {
    for (let i = 0; i < 1000 && updater.status().progress.phase !== phase; i++) await Bun.sleep(5);
    expect(updater.status().progress.phase as string).toBe(phase);
    return updater.status();
  };
  return {
    home,
    exe,
    updater,
    seen,
    logs,
    until,
    staged: () => existsSync(join(home, "updates", "1.2.0")),
  };
}

test("auto downloads a newer version by itself and offers it", async () => {
  const r = run(releaseServer({ version: "1.2.0" }).source);
  expect((await r.until("ready")).offer).toEqual({ version: "1.2.0", ready: true });
  expect(r.staged()).toBe(true);
  // Offered at once by the next start, before any answer from the network.
  const next = run(testSource({ url: "http://127.0.0.1:9", key: "" }), "auto", r);
  expect(next.updater.status().offer).toBeUndefined();
});

test("a version downloaded earlier is offered even offline", async () => {
  const server = releaseServer({ version: "1.2.0" });
  const first = run(server.source);
  await first.until("ready");
  first.updater.stop();
  stopServers();
  const next = run(server.source, "auto", first);
  expect(next.updater.status().offer).toEqual({ version: "1.2.0", ready: true });
  await Bun.sleep(50);
  expect(next.updater.status().offer).toEqual({ version: "1.2.0", ready: true });
});

test("ask only tells, until the user asks", async () => {
  const r = run(releaseServer({ version: "1.2.0" }).source, "ask");
  while (!r.updater.status().offer) await Bun.sleep(5);
  expect(r.updater.status().offer).toEqual({ version: "1.2.0", ready: false });
  expect(r.staged()).toBe(false);
  r.updater.update();
  await r.until("ready");
  expect(r.seen.some((s) => s.progress.phase === "downloading")).toBe(true);
});

test("asking while the automatic check in ask mode is still going downloads too", async () => {
  const r = run(releaseServer({ version: "1.2.0" }).source, "ask");
  r.updater.update();
  await r.until("ready");
});

test("off asks nobody anything, until the user does", async () => {
  const server = releaseServer({ version: "1.2.0" });
  const r = run(server.source, "off");
  await Bun.sleep(50);
  expect(server.requests).toEqual([]);
  r.updater.update();
  await r.until("ready");
});

test("a failed automatic check is only logged; asked for, it says why", async () => {
  const r = run(releaseServer({ version: "1.2.0", status: 503 }).source);
  expect((await r.until("failed")).offer).toBeUndefined();
  expect(r.logs[0]).toContain("HTTP 503");
});

test("nothing newer, or nothing signed yet", async () => {
  await run(releaseServer({ version: "1.1.0" }).source).until("newest");
  await run(releaseServer({ version: "1.2.0", missing: ["/update.json.sig"] }).source).until(
    "newest",
  );
});

test("a list with a wrong signature is never offered, and says so when asked", async () => {
  const server = releaseServer({ version: "1.2.0", change: { "/update.json": (b) => `${b} ` } });
  const r = run(server.source);
  const status = await r.until("manual");
  expect(status.offer).toBeUndefined();
  expect(JSON.stringify(status.progress)).toContain("signature is wrong");
  expect(r.logs).toEqual(["update list refused: signature"]);
});

test("a version that didn't start here is not offered or downloaded again", async () => {
  const home = realpathSync(newHome());
  writeRecord(home, { bad: ["1.2.0"] });
  const server = releaseServer({ version: "1.2.0" });
  const exe = join(home, "rig");
  writeFileSync(exe, fakeApp("1.1.0"));
  const r = run(server.source, "auto", { home, exe });
  expect((await r.until("manual")).offer).toBeUndefined();
  r.updater.update();
  await r.until("manual");
  expect(server.requests.some((q) => q.path.endsWith(".tar.gz"))).toBe(false);
});

test("an app Rig can't replace gets a link and no download", async () => {
  const server = releaseServer({ version: "1.2.0" });
  const r = run(server.source, "auto", { exe: "/nix/store/x/bin/rig" });
  expect((await r.until("manual")).offer).toMatchObject({
    version: "1.2.0",
    ready: false,
    url: "https://github.com/voidforgenz/rig/releases/tag/v1.2.0",
  });
  expect(r.staged()).toBe(false);
});

test("a Rig without a key checks nothing and says so when asked", async () => {
  const server = releaseServer({ version: "1.2.0" });
  const r = run({ ...server.source, publicKey: "" });
  await Bun.sleep(30);
  expect(r.updater.status().progress.phase).toBe("idle");
  r.updater.update();
  await r.until("manual");
  expect(server.requests).toEqual([]);
});

test("two windows download it once", async () => {
  const server = releaseServer({ version: "1.2.0" });
  const home = realpathSync(newHome());
  const release = takeLock(home);
  const exe = join(home, "rig");
  writeFileSync(exe, fakeApp("1.1.0"));
  const [a, b] = [
    run(server.source, "auto", { home, exe }),
    run(server.source, "auto", { home, exe }),
  ];
  await a.until("downloading");
  await b.until("downloading");
  await Bun.sleep(30);
  const archives = () => server.requests.filter((q) => q.path.endsWith(".tar.gz")).length;
  expect(archives()).toBe(0);
  release?.();
  await a.until("ready");
  await b.until("ready");
  expect(archives()).toBe(1);
});

test("a withdrawn version that was downloaded is dropped", async () => {
  for (const how of [
    { version: "1.2.0", missing: ["/update.json.sig"] }, // its signature was removed
    { version: "1.1.0" }, // the release is gone, and the newest is the one installed
  ]) {
    const server = releaseServer(how);
    const home = realpathSync(newHome());
    putStaged(home, { version: "1.2.0", key: server.key });
    const exe = join(home, "rig");
    writeFileSync(exe, fakeApp("1.1.0"));
    const r = run(server.source, "auto", { home, exe });
    expect(r.updater.status().offer?.ready).toBe(true);
    expect((await r.until("newest")).offer).toBeUndefined();
    expect(r.staged()).toBe(false);
  }
});

test("a later release that isn't signed yet doesn't withdraw the downloaded one", async () => {
  const server = releaseServer({ version: "1.3.0", missing: ["/update.json.sig"] });
  const home = realpathSync(newHome());
  putStaged(home, { version: "1.2.0", key: server.key });
  const exe = join(home, "rig");
  writeFileSync(exe, fakeApp("1.1.0"));
  const r = run(server.source, "auto", { home, exe });
  await Bun.sleep(50);
  expect(r.updater.status().offer).toEqual({ version: "1.2.0", ready: true });
});

test("a version that couldn't be put in place is only fetched again when asked", async () => {
  const server = releaseServer({ version: "1.2.0" });
  const home = realpathSync(newHome());
  writeRecord(home, { bad: [], stuck: "1.2.0" });
  const exe = join(home, "rig");
  writeFileSync(exe, fakeApp("1.1.0"));
  const r = run(server.source, "auto", { home, exe });
  expect((await r.until("manual")).offer?.url).toContain("v1.2.0");
  expect(r.staged()).toBe(false);
  r.updater.update();
  await r.until("ready");
});

test("when the choice can't be saved, asking says so and Rig goes on", async () => {
  if (process.getuid?.() === 0) return; // root may write anywhere
  const server = releaseServer({ version: "1.2.0" });
  const home = realpathSync(newHome());
  const { dir } = putStaged(home, { version: "1.2.0", key: server.key });
  const exe = join(home, "rig");
  writeFileSync(exe, fakeApp("1.1.0"));
  chmodSync(dir, 0o555);
  try {
    const r = run(server.source, "ask", { home, exe });
    r.updater.update();
    await r.until("failed");
  } finally {
    chmodSync(dir, 0o755);
  }
});

test("other open Rigs are counted", () => {
  const r = run(testSource({ url: "http://127.0.0.1:9", key: "" }));
  expect(r.updater.others()).toBe(0);
  noteRunning(r.home, r.exe, process.ppid);
  expect(r.updater.others()).toBe(1);
});
