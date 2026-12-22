import { describe, expect, test } from "bun:test";
import { isccArgs, numericVersion, setupName } from "../../../scripts/installer-lib.ts";
import {
  azureMetadata,
  innoSignCommand,
  signArgs,
  signingSuffix,
  winSigningFromEnv,
} from "../../../scripts/sign-win-lib.ts";

const THUMB = "0123456789ABCDEF0123456789ABCDEF01234567";
const AZURE = {
  RIG_WIN_SIGN_ENDPOINT: "https://eus.codesigning.azure.net",
  RIG_WIN_SIGN_ACCOUNT: "acct",
  RIG_WIN_SIGN_PROFILE: "prof",
};

describe("winSigningFromEnv", () => {
  test("nothing set, or set empty as an unset CI variable is: unsigned", () => {
    expect(winSigningFromEnv({})).toBeUndefined();
    expect(
      winSigningFromEnv({
        RIG_WIN_SIGN_ENDPOINT: "",
        RIG_WIN_SIGN_ACCOUNT: "",
        RIG_WIN_SIGN_PROFILE: "",
      }),
    ).toBeUndefined();
  });

  test("the three Azure names", () => {
    expect(winSigningFromEnv(AZURE)).toEqual({
      kind: "azure",
      endpoint: "https://eus.codesigning.azure.net",
      account: "acct",
      profile: "prof",
    });
  });

  test("half an Azure setup names what is missing", () => {
    expect(() => winSigningFromEnv({ ...AZURE, RIG_WIN_SIGN_PROFILE: "" })).toThrow(
      "Azure signing also needs RIG_WIN_SIGN_PROFILE.",
    );
  });

  test("a thumbprint, with the spaces the certificate window shows", () => {
    const spaced = THUMB.replace(/(..)/g, "$1 ");
    expect(winSigningFromEnv({ RIG_WIN_SIGN_THUMBPRINT: spaced })).toEqual({
      kind: "store",
      thumbprint: THUMB,
      untrusted: false,
    });
  });

  test("a malformed thumbprint, or both ways at once, throws", () => {
    expect(() => winSigningFromEnv({ RIG_WIN_SIGN_THUMBPRINT: "abc" })).toThrow("40-digit");
    expect(() => winSigningFromEnv({ ...AZURE, RIG_WIN_SIGN_THUMBPRINT: THUMB })).toThrow(
      "not both",
    );
  });
});

test("only a trusted signature gives a plain file name", () => {
  const store = { kind: "store", thumbprint: THUMB } as const;
  expect(setupName("1.2.3", "x64", signingSuffix(undefined))).toBe("rig-setup-1.2.3-x64-unsigned");
  expect(setupName("1.2.3", "x64", signingSuffix({ ...store, untrusted: true }))).toBe(
    "rig-setup-1.2.3-x64-untrusted",
  );
  expect(setupName("1.2.3", "x64", signingSuffix({ ...store, untrusted: false }))).toBe(
    "rig-setup-1.2.3-x64",
  );
  expect(setupName("1.2.3", "x64", signingSuffix(winSigningFromEnv(AZURE)))).toBe(
    "rig-setup-1.2.3-x64",
  );
});

describe("signArgs", () => {
  test("always timestamped; Azure passes the client and its metadata", () => {
    const signing = winSigningFromEnv(AZURE);
    if (signing?.kind !== "azure") throw new Error("not azure");
    expect(signArgs(signing, { dlib: "C:\\d.dll", metadata: "C:\\m.json" })).toEqual([
      ...["sign", "/fd", "SHA256", "/tr", "http://timestamp.acs.microsoft.com", "/td", "SHA256"],
      ...["/dlib", "C:\\d.dll", "/dmdf", "C:\\m.json"],
    ]);
    expect(() => signArgs(signing, undefined)).toThrow("client library");
  });

  test("the Azure CLI and environment logins stay available", () => {
    const signing = winSigningFromEnv(AZURE);
    if (signing?.kind !== "azure") throw new Error("not azure");
    const metadata = JSON.stringify(azureMetadata(signing));
    expect(metadata).not.toContain("AzureCliCredential");
    expect(metadata).not.toContain("EnvironmentCredential");
  });
});

describe("isccArgs", () => {
  const opts = {
    script: "rig.iss",
    version: "1.2.3-beta.1",
    cpu: "x64" as const,
    exe: "rig.exe",
    licenses: "lic",
    npmLicenses: "npm.txt",
    outDir: "dist",
    name: "setup",
  };

  test("unsigned: no sign tool", () => {
    expect(isccArgs(opts).join(" ")).not.toContain("igned");
  });

  test("signed: the tool with Inno's quoting, the script last", () => {
    const args = isccArgs({ ...opts, sign: ["C:\\Program Files\\signtool.exe", "sign"] });
    expect(args).toContain("/DSigned");
    expect(args).toContain("/Srigsign=$qC:\\Program Files\\signtool.exe$q sign $f");
    expect(args.at(-1)).toBe("rig.iss");
  });

  test("each installer runs on its own kind of Windows only", () => {
    expect(isccArgs(opts)).toContain("/DArch=x64os");
    expect(isccArgs({ ...opts, cpu: "arm64" })).toContain("/DArch=arm64");
    expect(setupName("1.2.3", "arm64", "-unsigned")).toBe("rig-setup-1.2.3-arm64-unsigned");
  });

  test("a $ in a path is doubled", () => {
    expect(innoSignCommand(["C:\\a$b\\signtool.exe"])).toBe("C:\\a$$b\\signtool.exe $f");
  });

  test("the file version is numeric", () => {
    expect(numericVersion("1.2.3-beta.1")).toBe("1.2.3");
    expect(() => numericVersion("next")).toThrow("not like 1.2.3");
  });
});
