import { describe, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { endTrial, noteRunning, readRecord, realExe } from "../../../src/update/folder.ts";
import { createInstaller } from "../../../src/update/installer.ts";
import type { UpdateMode } from "../../../src/update/mode.ts";
import { NOTE_VAR, noteText } from "../../../src/update/note.ts";
import { canReplace } from "../../../src/update/replace.ts";
import { fakeApp, newHome, putStaged, testKey } from "../../support/update.ts";

const key = testKey();
const OWN = 1;

function setup(o: { mode?: UpdateMode; platform?: NodeJS.Platform; current?: string } = {}) {
  const home = realpathSync(newHome());
  const bin = join(home, "bin");
  mkdirSync(bin);
  const exe = join(bin, "rig");
  writeFileSync(exe, fakeApp(o.current ?? "1.1.0"), { mode: 0o755 });
  const make = (current = o.current ?? "1.1.0") =>
    createInstaller({
      home,
      current,
      mode: () => o.mode ?? "auto",
      exe,
      publicKey: key.publicKey,
      platform: o.platform ?? process.platform,
      pid: OWN,
    });
  return {
    home,
    bin,
    exe,
    make,
    installer: make(),
    version: () => Bun.spawnSync([exe]).stdout.toString().trim(),
    put: (version: string, more: { by?: "auto" | "user"; app?: string } = {}) => {
      // The app's file is `rig` on the systems that run these tests, whichever they pretend to be.
      const { dir } = putStaged(home, { version, key, ...more });
      if (o.platform === "win32") writeFileSync(join(dir, "rig.exe"), more.app ?? fakeApp(version));
    },
    kinds: () =>
      readdirSync(bin)
        .map((n) => n.replace(/-\d+$/, ""))
        .sort(),
  };
}
const note = (env: Record<string, string>) => JSON.parse(env[NOTE_VAR] ?? "{}");

test("with nothing downloaded, nothing changes", async () => {
  const s = setup();
  expect(await s.installer.before()).toEqual({});
  expect(s.installer.after(1)).toBe(false);
  expect(s.version()).toBe("rig 1.1.0");
  expect(s.kinds()).toEqual(["rig"]);
});

for (const platform of ["darwin", "linux", "win32"] as const) {
  describe(`as on ${platform}`, () => {
    test("the new version takes the app's place, and the old one goes once it has shown its screen", async () => {
      const s = setup({ platform });
      s.put("1.2.0");
      expect(note(await s.installer.before())).toEqual({ kind: "updated", version: "1.2.0" });
      expect(s.version()).toBe("rig 1.2.0");
      expect(s.kinds()).toEqual([".rig.old", "rig"]);
      expect(readRecord(s.home).trial).toMatchObject({ version: "1.2.0", from: "1.1.0" });
      endTrial(s.home, s.exe);
      expect(s.installer.after(1)).toBe(false);
      expect(s.version()).toBe("rig 1.2.0");
      expect(s.kinds()).toEqual(["rig"]);
      expect(readdirSync(join(s.home, "updates"))).toEqual(["state.json"]);
      // Told once.
      expect(await s.installer.before()).toEqual({});
    });

    test("a version that ends with an error before its screen is undone, told once and never retried", async () => {
      const s = setup({ platform });
      s.put("1.2.0");
      await s.installer.before();
      expect(s.installer.after(134)).toBe(true);
      expect(s.version()).toBe("rig 1.1.0");
      expect(readRecord(s.home)).toEqual({ bad: ["1.2.0"] });
      s.put("1.2.0");
      expect(note(await s.installer.before())).toEqual({ kind: "undone", version: "1.2.0" });
      expect(s.version()).toBe("rig 1.1.0");
      expect(s.installer.after(1)).toBe(false);
      // A later one still installs.
      s.put("1.2.1");
      expect(note(await s.installer.before())).toEqual({ kind: "updated", version: "1.2.1" });
      expect(s.version()).toBe("rig 1.2.1");
    });
  });
}

test("an undo right after the swap keeps the old app, though the clock hasn't moved", async () => {
  const now = spyOn(Date, "now").mockReturnValue(Date.now());
  try {
    const s = setup({ platform: "win32" });
    s.put("1.2.0");
    await s.installer.before();
    expect(s.installer.after(1)).toBe(true);
    expect(s.version()).toBe("rig 1.1.0");
  } finally {
    now.mockRestore();
  }
});

test("quitting, or being ended, before the first screen undoes nothing", async () => {
  const s = setup();
  s.put("1.2.0");
  await s.installer.before();
  for (const code of [0, 129, 130, 131, 143, 149, 3221225786])
    expect(s.installer.after(code)).toBe(false);
  expect(s.version()).toBe("rig 1.2.0");
  // The next start of `rig` is the new version, still on trial.
  const next = s.make("1.2.0");
  expect(await next.before()).toEqual({});
  expect(next.after(1)).toBe(true);
  expect(s.version()).toBe("rig 1.1.0");
});

test("it waits while another Rig is open", async () => {
  const s = setup();
  s.put("1.2.0");
  const forget = noteRunning(s.home, s.exe, process.pid);
  expect(await s.installer.before()).toEqual({});
  expect(s.version()).toBe("rig 1.1.0");
  forget();
  await s.installer.before();
  expect(s.version()).toBe("rig 1.2.0");
});

test("another Rig started from the old app during the swap doesn't end the trial", async () => {
  const s = setup();
  s.put("1.2.0");
  await s.installer.before();
  // Its supervisor was loaded before the file changed, so it still is 1.1.0.
  noteRunning(s.home, s.exe, process.pid);
  const second = createInstaller({
    home: s.home,
    current: "1.1.0",
    mode: () => "auto",
    exe: s.exe,
    publicKey: key.publicKey,
    pid: process.pid,
  });
  noteRunning(s.home, s.exe, process.ppid);
  expect(await second.before()).toEqual({});
  expect(second.after(1)).toBe(false);
  expect(s.installer.after(1)).toBe(true);
  expect(s.version()).toBe("rig 1.1.0");
});

test("each Rig is noted while it runs", () => {
  const s = setup();
  expect(readdirSync(join(s.home, "running"))).toEqual([`${OWN}.json`]);
  s.installer.stop();
  expect(readdirSync(join(s.home, "running"))).toEqual([]);
});

test("in ask and off mode only a version the user asked for is installed", async () => {
  for (const mode of ["ask", "off"] as const) {
    const s = setup({ mode });
    s.put("1.2.0", { by: "auto" });
    expect(await s.installer.before()).toEqual({});
    expect(s.version()).toBe("rig 1.1.0");
    s.put("1.2.0", { by: "user" });
    await s.installer.before();
    expect(s.version()).toBe("rig 1.2.0");
  }
});

test("a download changed after its checks is not installed", async () => {
  const s = setup();
  s.put("1.2.0");
  writeFileSync(join(s.home, "updates", "1.2.0", "rig"), fakeApp("6.6.6"));
  expect(note(await s.installer.before())).toMatchObject({ kind: "failed", version: "1.2.0" });
  expect(s.version()).toBe("rig 1.1.0");
  expect(s.kinds()).toEqual(["rig"]);
  expect(readRecord(s.home)).toEqual({ bad: [], stuck: "1.2.0" });
});

test("versions only go up, also after an update in the same run", async () => {
  const s = setup();
  s.put("1.2.0");
  await s.installer.before();
  endTrial(s.home, s.exe);
  s.put("1.1.5");
  expect(await s.installer.before()).toEqual({});
  expect(s.version()).toBe("rig 1.2.0");
});

test("a trial whose swap never happened is dropped", async () => {
  const s = setup();
  s.put("1.2.0");
  await s.installer.before();
  // As if the machine stopped before the new file was in place.
  writeFileSync(s.exe, fakeApp("1.1.0"));
  const next = s.make("1.1.0");
  await next.before();
  expect(next.after(1)).toBe(false);
  expect(readRecord(s.home).trial).toBeUndefined();
});

test("a link to the app stays a link", async () => {
  const s = setup();
  const link = join(s.home, "linked-rig");
  symlinkSync(s.exe, link);
  expect(realExe(link)).toBe(s.exe);
  s.put("1.2.0");
  const installer = createInstaller({
    home: s.home,
    current: "1.1.0",
    mode: () => "auto",
    exe: link,
    publicKey: key.publicKey,
    pid: OWN,
  });
  await installer.before();
  expect(Bun.spawnSync([link]).stdout.toString()).toBe("rig 1.2.0\n");
});

test("Rig leaves a folder it can't write to, and a package manager's copy, alone", async () => {
  const s = setup();
  expect(canReplace(s.exe)).toBe(true);
  expect(s.kinds()).toEqual(["rig"]);
  const kept = join(s.home, "Cellar", "rig", "bin");
  mkdirSync(kept, { recursive: true });
  expect(canReplace(join(kept, "rig"))).toBe(false);
  expect(canReplace("/nix/store/abc-rig/bin/rig")).toBe(false);
  expect(canReplace("C:\\Users\\x\\scoop\\apps\\rig\\rig.exe")).toBe(false);
  expect(canReplace("/no/such/folder/rig")).toBe(false);
  if (process.getuid?.() === 0) return; // root may write anywhere
  s.put("1.2.0");
  chmodSync(s.bin, 0o555);
  try {
    expect(await s.installer.before()).toEqual({});
  } finally {
    chmodSync(s.bin, 0o755);
  }
  expect(s.version()).toBe("rig 1.1.0");
  expect(existsSync(join(s.home, "updates", "1.2.0"))).toBe(true);
});

test("the notices", () => {
  expect(noteText('{"kind":"updated","version":"1.2.0"}')).toBe(
    "Updated to Rig 1.2.0. https://github.com/voidforgenz/rig/releases/tag/v1.2.0",
  );
  expect(noteText('{"kind":"undone","version":"1.2.0"}')).toContain("went back to the version");
  expect(noteText('{"kind":"failed","version":"1.2.0","reason":"disk full"}')).toContain(
    "Couldn't install Rig 1.2.0: disk full.",
  );
  for (const junk of [undefined, "", "junk", "null", "{}", '{"kind":"new","version":"1.2.0"}']) {
    expect(noteText(junk)).toBeUndefined();
  }
});
