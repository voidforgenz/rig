import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { look, type Run, stage, tarCommand } from "../../../src/update/fetch.ts";
import { readStaged } from "../../../src/update/folder.ts";
import { thisSystem } from "../../../src/update/list.ts";
import { testSource } from "../../../src/update/source.ts";
import { fakeApp, newHome, putStaged, releaseServer, stopServers } from "../../support/update.ts";

afterEach(stopServers);

const signal = new AbortController().signal;
const platform = process.platform;

function staging(server: ReturnType<typeof releaseServer>, more: object = {}) {
  const home = newHome();
  const progress: number[] = [];
  return {
    home,
    progress,
    options: {
      home,
      exe: join(home, "rig"),
      platform,
      by: () => "auto" as const,
      signal,
      onProgress: (n: number) => void progress.push(n),
      ...more,
    },
    staged: () =>
      readStaged(home, {
        publicKey: server.source.publicKey,
        current: "1.1.0",
        system: thisSystem(),
        platform,
      }),
    left: () => (existsSync(join(home, "updates")) ? readdirSync(join(home, "updates")) : []),
  };
}

async function found(server: ReturnType<typeof releaseServer>) {
  const looked = await look(server.source, { current: "1.1.0", system: thisSystem(), signal });
  if (!looked.found) throw new Error(looked.why);
  return looked.found;
}

describe("look", () => {
  const ask = (source: ReturnType<typeof testSource>, current = "1.1.0") =>
    look(source, { current, system: thisSystem(), signal });

  test("finds a newer signed release, and says nothing about this Rig when asking", async () => {
    const server = releaseServer({ version: "1.2.0" });
    expect((await ask(server.source)).found?.version).toBe("1.2.0");
    expect(server.requests.map((r) => r.path).sort()).toEqual(["/update.json", "/update.json.sig"]);
    for (const { headers } of server.requests) {
      expect(headers["user-agent"]).toBe("rig");
      expect(JSON.stringify(headers)).not.toContain("1.1.0");
    }
  });

  test("the same version is not newer", async () => {
    const server = releaseServer({ version: "1.2.0" });
    expect(await ask(server.source, "1.2.0")).toEqual({ why: "not newer" });
  });

  test("a release that isn't signed yet, or none at all, is nothing to install", async () => {
    const server = releaseServer({ version: "1.2.0", missing: ["/update.json.sig"] });
    expect(await ask(server.source)).toEqual({ why: "none", unsigned: "1.2.0" });
    const empty = releaseServer({
      version: "1.2.0",
      missing: ["/update.json", "/update.json.sig"],
    });
    expect(await ask(empty.source)).toEqual({ why: "none" });
  });

  test("a changed list is refused", async () => {
    const server = releaseServer({ version: "1.2.0", change: { "/update.json": (b) => `${b} ` } });
    expect(await ask(server.source)).toEqual({ why: "signature" });
  });

  test("offline and server errors throw", async () => {
    await expect(ask(testSource({ url: "http://127.0.0.1:9", key: "x" }))).rejects.toThrow();
    const server = releaseServer({ version: "1.2.0", status: 503 });
    await expect(ask(server.source)).rejects.toThrow("HTTP 503");
  });
});

describe("stage", () => {
  test("downloads, unpacks and checks the app, then keeps only it and its signed list", async () => {
    const server = releaseServer({ version: "1.2.0" });
    const s = staging(server);
    await stage(await found(server), server.source, s.options);
    const staged = s.staged();
    expect(staged).toMatchObject({ version: "1.2.0", by: "auto" });
    expect(readFileSync(staged?.app ?? "", "utf8")).toBe(fakeApp("1.2.0"));
    expect(readdirSync(staged?.dir ?? "").sort()).toEqual([
      "done.json",
      "rig",
      "update.json",
      "update.json.sig",
    ]);
    expect(s.progress.at(-1)).toBe(staged?.file.size);
  });

  test("an older download is removed; other files in the folder stay", async () => {
    const server = releaseServer({ version: "1.2.0" });
    const s = staging(server);
    mkdirSync(join(s.home, "updates", "1.1.5"), { recursive: true });
    writeFileSync(join(s.home, "updates", "state.json"), "{}");
    await stage(await found(server), server.source, s.options);
    expect(s.left().sort()).toEqual(["1.2.0", "state.json"]);
  });

  const archive = "/1.2.0/rig-test.tar.gz";

  test("a failed download leaves an older one that is ready", async () => {
    const server = releaseServer({ version: "1.2.0", missing: [archive] });
    const s = staging(server);
    putStaged(s.home, { version: "1.1.5" });
    await expect(stage(await found(server), server.source, s.options)).rejects.toThrow();
    expect(s.left()).toEqual(["1.1.5"]);
  });
  for (const [name, options, message] of [
    ["cut short", { change: { [archive]: (b: Buffer) => b.subarray(0, 20) } }, "cut short"],
    ["changed", { change: { [archive]: flip } }, "checksum is wrong"],
    ["too long", { change: { [archive]: (b: Buffer) => Buffer.concat([b, b]) } }, "larger than"],
    ["missing", { missing: [archive] }, "HTTP 404"],
    ["another version inside", { app: fakeApp("1.9.9") }, "doesn't start"],
    ["an app that exits with an error", { app: "#!/bin/sh\nexit 3\n" }, "doesn't start"],
    ["not the app that was signed", { appHash: "c".repeat(64) }, "app's checksum is wrong"],
    ["no app in it", { inside: "rig-test/other" }, "couldn't unpack it"],
  ] as const) {
    test(`a download that is ${name} is refused and leaves nothing`, async () => {
      const server = releaseServer({ version: "1.2.0", ...options });
      const s = staging(server);
      await expect(stage(await found(server), server.source, s.options)).rejects.toThrow(message);
      expect(s.left()).toEqual([]);
      expect(s.staged()).toBeUndefined();
    });
  }

  test("a download that stops arriving is given up", async () => {
    const server = releaseServer({ version: "1.2.0", hang: archive });
    const s = staging(server, { stallMs: 50 });
    await expect(stage(await found(server), server.source, s.options)).rejects.toThrow("stopped");
    expect(s.left()).toEqual([]);
  });

  test("the new app is run without Rig's own variables", async () => {
    const app =
      '#!/bin/sh\nif [ -n "$RIG_ADAPTER$RIG_SUPERVISED" ]; then exit 1; fi\necho "rig 1.2.0 (abc 2026-01-01)"\n';
    const server = releaseServer({ version: "1.2.0", app });
    const s = staging(server);
    process.env.RIG_SUPERVISED = "1";
    try {
      await stage(await found(server), server.source, s.options);
    } finally {
      delete process.env.RIG_SUPERVISED;
    }
    expect(s.staged()?.version).toBe("1.2.0");
  });
});

function flip(b: Buffer): Buffer {
  const out = Buffer.from(b);
  out[out.length - 1] = (out.at(-1) ?? 0) ^ 1;
  return out;
}

describe("the Mac signature", () => {
  const signedBy = (team: string | undefined, verifies: boolean) => {
    const commands: string[][] = [];
    const run: Run = async (cmd) => {
      commands.push(cmd);
      const out = { code: 0, stdout: "", stderr: "" };
      if (cmd.includes("--display")) {
        return { ...out, stderr: `Identifier=rig\nTeamIdentifier=${team ?? "not set"}\n` };
      }
      if (cmd.includes("--verify")) return { ...out, code: verifies ? 0 : 3 };
      const proc = Bun.spawnSync(cmd);
      return { code: proc.exitCode, stdout: proc.stdout.toString(), stderr: "" };
    };
    return { run, commands };
  };
  const attempt = async (codesign: ReturnType<typeof signedBy>) => {
    const server = releaseServer({ version: "1.2.0" });
    // Staged as on a Mac, whatever runs the test.
    const s = staging(server, { platform: "darwin", run: codesign.run });
    await stage(await found(server), server.source, s.options);
  };
  const mac = process.platform === "darwin";

  test.if(mac)("must be from the team that signed the running app", async () => {
    const good = signedBy("ABCDE12345", true);
    await attempt(good);
    const verify = good.commands.find((c) => c.includes("--verify"));
    expect(verify).toContain(
      '=anchor apple generic and certificate leaf[subject.OU] = "ABCDE12345"',
    );
    await expect(attempt(signedBy("ABCDE12345", false))).rejects.toThrow("same developer");
  });

  test.if(mac)("is not asked for when this Rig has none", async () => {
    const unsigned = signedBy(undefined, false);
    await attempt(unsigned);
    expect(unsigned.commands.some((c) => c.includes("--verify"))).toBe(false);
  });
});

test("tar is the system's own: on Windows, Git's can't read a .zip", () => {
  expect(tarCommand("darwin")).toBe("/usr/bin/tar");
  expect(tarCommand("linux")).toBe("tar");
  expect(tarCommand("win32", { SystemRoot: "D:\\Win" })).toBe(
    join("D:\\Win", "System32", "tar.exe"),
  );
});
