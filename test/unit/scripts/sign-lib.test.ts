import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTargets } from "../../../scripts/build-lib.ts";
import {
  prepareSignedOpentui,
  type Run,
  removeOutputOnBuildFailure,
  removeOutputOnFailure,
  signDarwin,
  signingFromEnv,
  unsignedNotice,
} from "../../../scripts/sign-lib.ts";

const IDENTITY = "Developer ID Application: Example Ltd (TEAM123456)";
const PROFILE = "rig-notary";
const FILE = "/repo/dist/rig-darwin-arm64";
const ENTITLEMENTS = "/repo/packaging/entitlements.plist";
const WORK = "/tmp/rig-sign-x";
const ZIP = join(WORK, "rig-darwin-arm64.zip");

const SIGN = [
  "codesign",
  "--force",
  "--sign",
  IDENTITY,
  "--options",
  "runtime",
  "--timestamp",
  "--entitlements",
  ENTITLEMENTS,
  FILE,
];
const VERIFY = ["codesign", "--verify", "--strict", "--verbose=2", FILE];
const DISPLAY = ["codesign", "--display", "--entitlements", "-", FILE];
const ZIP_CMD = ["ditto", "-c", "-k", "--keepParent", FILE, ZIP];
const SUBMIT = [
  "xcrun",
  "notarytool",
  "submit",
  ZIP,
  "--keychain-profile",
  PROFILE,
  "--wait",
  "--timeout",
  "1h",
  "--output-format",
  "json",
];

/** A `run` that records each command and answers from `replies` (by command line), else exit 0. */
function fakeRun(replies: Record<string, Partial<ReturnType<Run>>> = {}) {
  const calls: string[][] = [];
  const run: Run = (cmd) => {
    calls.push(cmd);
    return { exitCode: 0, stdout: "", stderr: "", ...replies[cmd.join(" ")] };
  };
  return { calls, run };
}

const accepted = (id: string) => ({
  stdout: JSON.stringify({ id, status: "Accepted", message: "Processing complete" }),
});

function sign(env: Record<string, string | undefined>, run: Run) {
  const lines: string[] = [];
  signDarwin(FILE, env, {
    run,
    log: (l) => lines.push(l),
    entitlements: ENTITLEMENTS,
    workDir: WORK,
  });
  return lines;
}

describe("signingFromEnv", () => {
  test("neither name set: unsigned", () => {
    expect(signingFromEnv({})).toBeUndefined();
    expect(signingFromEnv({ RIG_SIGN_IDENTITY: "", RIG_NOTARY_PROFILE: "" })).toBeUndefined();
  });

  test("an identity alone: sign only", () => {
    expect(signingFromEnv({ RIG_SIGN_IDENTITY: IDENTITY })).toEqual({ identity: IDENTITY });
  });

  test("both: sign and notarize", () => {
    expect(signingFromEnv({ RIG_SIGN_IDENTITY: IDENTITY, RIG_NOTARY_PROFILE: PROFILE })).toEqual({
      identity: IDENTITY,
      profile: PROFILE,
    });
  });

  test("a notary profile without an identity fails and says what is missing", () => {
    expect(() => signingFromEnv({ RIG_NOTARY_PROFILE: PROFILE })).toThrow(
      "RIG_NOTARY_PROFILE is set but RIG_SIGN_IDENTITY is not: notarizing needs a signed binary.",
    );
  });
});

describe("signDarwin", () => {
  test("unset: runs nothing and prints one notice naming the two variables", () => {
    const { calls, run } = fakeRun();
    const lines = sign({}, run);
    expect(calls).toEqual([]);
    expect(lines).toEqual([unsignedNotice(FILE)]);
    expect(lines[0]).toContain("unsigned");
    expect(lines[0]).toContain("RIG_SIGN_IDENTITY");
    expect(lines[0]).toContain("RIG_NOTARY_PROFILE");
  });

  test("identity: signs with the hardened runtime and entitlements, verifies, shows the entitlements", () => {
    const { calls, run } = fakeRun({ [DISPLAY.join(" ")]: { stdout: "[Key] allow-jit" } });
    const lines = sign({ RIG_SIGN_IDENTITY: IDENTITY }, run);
    expect(calls).toEqual([SIGN, VERIFY, DISPLAY]);
    expect(lines.join("\n")).toContain("[Key] allow-jit");
  });

  test("a failed codesign fails the build before verifying", () => {
    const { calls, run } = fakeRun({
      [SIGN.join(" ")]: { exitCode: 1, stderr: "no identity found" },
    });
    expect(() => sign({ RIG_SIGN_IDENTITY: IDENTITY }, run)).toThrow("no identity found");
    expect(calls).toEqual([SIGN]);
  });

  test("a failed verification fails the build", () => {
    const { calls, run } = fakeRun({
      [VERIFY.join(" ")]: { exitCode: 3, stderr: "invalid signature" },
    });
    expect(() => sign({ RIG_SIGN_IDENTITY: IDENTITY }, run)).toThrow("invalid signature");
    expect(calls).toEqual([SIGN, VERIFY]);
  });

  test("identity and profile: signs, verifies, zips with ditto, submits and waits; prints the id", () => {
    const { calls, run } = fakeRun({ [SUBMIT.join(" ")]: accepted("1111-2222") });
    const lines = sign({ RIG_SIGN_IDENTITY: IDENTITY, RIG_NOTARY_PROFILE: PROFILE }, run);
    expect(calls).toEqual([SIGN, VERIFY, DISPLAY, ZIP_CMD, SUBMIT]);
    expect(lines.join("\n")).toContain("1111-2222");
    expect(lines.join("\n")).toContain("Accepted");
  });

  test("a result other than Accepted fails the build and names the id and the log command", () => {
    const { run } = fakeRun({
      [SUBMIT.join(" ")]: {
        stdout: JSON.stringify({ id: "3333", status: "Invalid", message: "Processing complete" }),
      },
    });
    const env = { RIG_SIGN_IDENTITY: IDENTITY, RIG_NOTARY_PROFILE: PROFILE };
    expect(() => sign(env, run)).toThrow(
      `Notarization 3333: Invalid. Details: xcrun notarytool log 3333 --keychain-profile ${PROFILE}`,
    );
  });

  test("notarytool exiting non-zero fails the build, also with no JSON", () => {
    const { run } = fakeRun({
      [SUBMIT.join(" ")]: { exitCode: 69, stdout: "", stderr: "No Keychain password item found" },
    });
    const env = { RIG_SIGN_IDENTITY: IDENTITY, RIG_NOTARY_PROFILE: PROFILE };
    expect(() => sign(env, run)).toThrow("No Keychain password item found");
  });

  test("notarytool exiting 0 without a status fails and shows what it printed", () => {
    const { run } = fakeRun({
      [SUBMIT.join(" ")]: { stdout: '{"submissionId":"5555"}', stderr: "note: odd output" },
    });
    const env = { RIG_SIGN_IDENTITY: IDENTITY, RIG_NOTARY_PROFILE: PROFILE };
    let message = "";
    try {
      sign(env, run);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain("no status");
    expect(message).toContain('{"submissionId":"5555"}');
    expect(message).toContain("note: odd output");
  });

  test("a --wait that times out (still In Progress) fails the build", () => {
    const { run } = fakeRun({
      [SUBMIT.join(" ")]: { stdout: JSON.stringify({ id: "6666", status: "In Progress" }) },
    });
    const env = { RIG_SIGN_IDENTITY: IDENTITY, RIG_NOTARY_PROFILE: PROFILE };
    expect(() => sign(env, run)).toThrow("Notarization 6666: In Progress.");
  });

  test("a failed zip never submits", () => {
    const { calls, run } = fakeRun({ [ZIP_CMD.join(" ")]: { exitCode: 1, stderr: "ditto: x" } });
    const env = { RIG_SIGN_IDENTITY: IDENTITY, RIG_NOTARY_PROFILE: PROFILE };
    expect(() => sign(env, run)).toThrow("ditto: x");
    expect(calls).toEqual([SIGN, VERIFY, DISPLAY, ZIP_CMD]);
  });

  test("prints only the two names from the environment, never another value", () => {
    const { run } = fakeRun({ [SUBMIT.join(" ")]: accepted("4444") });
    const secrets = {
      APPLE_ID: "someone@example.com",
      APPLE_APP_PASSWORD: "abcd-efgh-ijkl-mnop",
      APPLE_TEAM_ID: "SECRETTEAM",
    };
    const out = sign({ ...secrets, RIG_SIGN_IDENTITY: IDENTITY, RIG_NOTARY_PROFILE: PROFILE }, run);
    const text = out.join("\n");
    for (const value of Object.values(secrets)) expect(text).not.toContain(value);
    expect(text).toContain(IDENTITY);
    expect(text).toContain(PROFILE);
  });
});

describe("prepareSignedOpentui", () => {
  test("copies the target's OpenTUI package to the dir and signs the dylib copy there", () => {
    const [darwin] = parseTargets(["darwin-arm64"]);
    if (!darwin) throw new Error("no darwin target");
    const root = mkdtempSync(join(tmpdir(), "rig-root-"));
    const pkg = join(root, "node_modules", "@opentui", "core-darwin-arm64");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "index.bun.js"), "export default 1");
    writeFileSync(join(pkg, "libopentui.dylib"), "lib");
    const dir = mkdtempSync(join(tmpdir(), "rig-opentui-"));
    const { calls, run } = fakeRun();
    prepareSignedOpentui(darwin, root, dir, IDENTITY, run);
    const lib = join(dir, "libopentui.dylib");
    expect(readFileSync(join(dir, "index.bun.js"), "utf8")).toBe("export default 1");
    expect(readFileSync(lib, "utf8")).toBe("lib");
    expect(calls).toEqual([
      ["codesign", "--force", "--sign", IDENTITY, "--options", "runtime", "--timestamp", lib],
      ["codesign", "--verify", "--strict", "--verbose=2", lib],
    ]);
    expect(existsSync(join(pkg, "libopentui.dylib"))).toBe(true);
    expect(readFileSync(join(pkg, "libopentui.dylib"), "utf8")).toBe("lib");
  });
});

describe("removeOutputOnFailure", () => {
  const signed = { identity: IDENTITY };
  const notarized = { identity: IDENTITY, profile: PROFILE };
  const output = () => {
    const file = join(mkdtempSync(join(tmpdir(), "rig-out-")), "rig-darwin-arm64");
    writeFileSync(file, "binary");
    return file;
  };
  /** Runs signDarwin on `file` with the command at `failAt` failing (or answering `reply`). */
  const signStep = (file: string, env: Record<string, string>, fail: string[], reply = {}) => {
    const run: Run = (cmd) => {
      const failed = cmd[0] === fail[0] && cmd[1] === fail[1] && cmd[2] === fail[2];
      return { exitCode: failed ? 1 : 0, stdout: "", stderr: failed ? "boom" : "", ...reply };
    };
    return () =>
      signDarwin(file, env, { run, log: () => {}, entitlements: ENTITLEMENTS, workDir: WORK });
  };
  const both = { RIG_SIGN_IDENTITY: IDENTITY, RIG_NOTARY_PROFILE: PROFILE };

  for (const [step, fail] of [
    ["codesign", ["codesign", "--force", "--sign"]],
    ["verify", ["codesign", "--verify", "--strict"]],
    ["display", ["codesign", "--display", "--entitlements"]],
    ["zip", ["ditto", "-c", "-k"]],
    ["submit", ["xcrun", "notarytool", "submit"]],
  ] as const) {
    test(`a failed ${step} removes the output, says so and rethrows`, () => {
      const file = output();
      const lines: string[] = [];
      expect(() =>
        removeOutputOnFailure(file, notarized, signStep(file, both, [...fail]), (l) =>
          lines.push(l),
        ),
      ).toThrow("boom");
      expect(existsSync(file)).toBe(false);
      expect(lines).toEqual([
        "Removed rig-darwin-arm64: signing was requested and failed, so no unfinished binary is left.",
      ]);
    });
  }

  test("a result other than Accepted removes the output", () => {
    const file = output();
    const reply = { stdout: JSON.stringify({ id: "7", status: "Invalid" }) };
    expect(() =>
      removeOutputOnFailure(file, notarized, signStep(file, both, ["none"], reply), () => {}),
    ).toThrow("Notarization 7: Invalid.");
    expect(existsSync(file)).toBe(false);
  });

  test("a failure before the compile removes a binary left by an earlier build", () => {
    const file = output();
    expect(() =>
      removeOutputOnFailure(
        file,
        signed,
        () => {
          throw new Error("no identity found");
        },
        () => {},
      ),
    ).toThrow("no identity found");
    expect(existsSync(file)).toBe(false);
  });

  test("success keeps the output and prints nothing", () => {
    const file = output();
    const lines: string[] = [];
    removeOutputOnFailure(
      file,
      signed,
      () => {},
      (l) => lines.push(l),
    );
    expect(readFileSync(file, "utf8")).toBe("binary");
    expect(lines).toEqual([]);
  });

  test("unsigned: a failure leaves the output alone, as before", () => {
    const file = output();
    const lines: string[] = [];
    expect(() =>
      removeOutputOnFailure(
        file,
        undefined,
        () => {
          throw new Error("x");
        },
        (l) => lines.push(l),
      ),
    ).toThrow("x");
    expect(existsSync(file)).toBe(true);
    expect(lines).toEqual([]);
  });

  test("nothing to remove: no line is printed", () => {
    const file = join(mkdtempSync(join(tmpdir(), "rig-out-")), "rig-darwin-arm64");
    const lines: string[] = [];
    expect(() =>
      removeOutputOnFailure(
        file,
        signed,
        () => {
          throw new Error("x");
        },
        (l) => lines.push(l),
      ),
    ).toThrow("x");
    expect(lines).toEqual([]);
  });
});

describe("removeOutputOnBuildFailure", () => {
  const signed = { identity: IDENTITY };
  const output = () => {
    const file = join(mkdtempSync(join(tmpdir(), "rig-out-")), "rig-darwin-arm64");
    writeFileSync(file, "old binary");
    return file;
  };
  const failing = { success: false, logs: ["error: boom"] };

  test("signed: a compile failure removes an older output and says why", async () => {
    const file = output();
    const lines: string[] = [];
    const result = await removeOutputOnBuildFailure(
      file,
      signed,
      async () => failing,
      (l) => lines.push(l),
    );
    expect(result).toBe(failing);
    expect(existsSync(file)).toBe(false);
    expect(lines).toEqual([
      "Removed rig-darwin-arm64: the signed build failed to compile, so no unfinished binary is left.",
    ]);
  });

  test("signed: a thrown build error removes the output and rethrows", async () => {
    const file = output();
    await expect(
      removeOutputOnBuildFailure(
        file,
        signed,
        async () => {
          throw new Error("crash");
        },
        () => {},
      ),
    ).rejects.toThrow("crash");
    expect(existsSync(file)).toBe(false);
  });

  test("unsigned: a compile failure keeps the older output", async () => {
    const file = output();
    const lines: string[] = [];
    await removeOutputOnBuildFailure(
      file,
      undefined,
      async () => failing,
      (l) => lines.push(l),
    );
    expect(readFileSync(file, "utf8")).toBe("old binary");
    expect(lines).toEqual([]);
  });

  test("signed: a successful compile keeps the output", async () => {
    const file = output();
    await removeOutputOnBuildFailure(
      file,
      signed,
      async () => ({ success: true }),
      () => {},
    );
    expect(existsSync(file)).toBe(true);
  });
});
