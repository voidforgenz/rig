/**
 * Authenticode signing on Windows, for build.ts and installer.ts. Two ways, from the environment:
 *
 * - Azure Artifact Signing: RIG_WIN_SIGN_ENDPOINT, RIG_WIN_SIGN_ACCOUNT and RIG_WIN_SIGN_PROFILE. The
 *   key stays in Azure; the login is the Azure CLI's (`az login`, or azure/login in CI) or the
 *   AZURE_* variables. None of the three names is a secret.
 * - A certificate in the Windows store (a USB token or cloud-HSM one shows up there too):
 *   RIG_WIN_SIGN_THUMBPRINT. RIG_WIN_SIGN_UNTRUSTED=1 accepts one Windows does not trust, to try the
 *   pipeline with a self-signed certificate; the installer is then named `-untrusted`.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Target } from "./build-lib.ts";
import type { Run } from "./sign-lib.ts";

type Env = Record<string, string | undefined>;

export type WinSigning =
  | { kind: "azure"; endpoint: string; account: string; profile: string }
  | { kind: "store"; thumbprint: string; untrusted: boolean };

const AZURE_VARS = [
  "RIG_WIN_SIGN_ENDPOINT",
  "RIG_WIN_SIGN_ACCOUNT",
  "RIG_WIN_SIGN_PROFILE",
] as const;

/** Nothing set: undefined. Half an Azure setup, both ways at once or a malformed value throws. */
export function winSigningFromEnv(env: Env): WinSigning | undefined {
  const [endpoint, account, profile] = AZURE_VARS.map((name) => env[name]?.trim() || undefined);
  const thumbprint = env.RIG_WIN_SIGN_THUMBPRINT?.replace(/\s/g, "") || undefined;
  const untrusted = env.RIG_WIN_SIGN_UNTRUSTED === "1";
  if (endpoint || account || profile) {
    if (thumbprint) {
      throw new Error("Set RIG_WIN_SIGN_THUMBPRINT or the Azure RIG_WIN_SIGN_* names, not both.");
    }
    if (!endpoint || !account || !profile) {
      const missing = AZURE_VARS.filter((name) => !env[name]?.trim());
      throw new Error(`Azure signing also needs ${missing.join(" and ")}.`);
    }
    if (!endpoint.startsWith("https://")) {
      throw new Error("RIG_WIN_SIGN_ENDPOINT must be an https:// address.");
    }
    return { kind: "azure", endpoint, account, profile };
  }
  if (!thumbprint) return undefined;
  if (!/^[0-9a-f]{40}$/i.test(thumbprint)) {
    throw new Error("RIG_WIN_SIGN_THUMBPRINT must be a 40-digit SHA-1 thumbprint.");
  }
  return { kind: "store", thumbprint, untrusted };
}

/** What the installer's file name ends in, so a file that is not properly signed says so. */
export function signingSuffix(signing: WinSigning | undefined): string {
  if (!signing) return "-unsigned";
  return signing.kind === "store" && signing.untrusted ? "-untrusted" : "";
}

/** The client's `metadata.json`. Only the environment and Azure CLI logins are tried. */
export function azureMetadata(signing: Extract<WinSigning, { kind: "azure" }>): object {
  return {
    Endpoint: signing.endpoint,
    CodeSigningAccountName: signing.account,
    CertificateProfileName: signing.profile,
    ExcludeCredentials: [
      "ManagedIdentityCredential",
      "WorkloadIdentityCredential",
      "SharedTokenCacheCredential",
      "VisualStudioCredential",
      "VisualStudioCodeCredential",
      "AzurePowerShellCredential",
      "AzureDeveloperCliCredential",
      "InteractiveBrowserCredential",
    ],
  };
}

/**
 * `signtool sign` without the file. Always timestamped: Artifact Signing certificates last three
 * days, and the timestamp is what keeps the signature valid after that.
 */
export function signArgs(
  signing: WinSigning,
  azure: { dlib: string; metadata: string } | undefined,
): string[] {
  const common = ["/fd", "SHA256", "/tr", "http://timestamp.acs.microsoft.com", "/td", "SHA256"];
  if (signing.kind === "store") return ["sign", ...common, "/sha1", signing.thumbprint];
  if (!azure) throw new Error("Azure signing needs the client library and its metadata file.");
  return ["sign", ...common, "/dlib", azure.dlib, "/dmdf", azure.metadata];
}

/**
 * A command as Inno Setup's `/S` option takes it: `$q` is a quote and `$f` the (quoted) file to
 * sign. A `$` of our own is doubled.
 */
export function innoSignCommand(cmd: string[]): string {
  const quoted = cmd.map((arg) => {
    const text = arg.replaceAll("$", "$$$$");
    return /\s/.test(text) ? `$q${text}$q` : text;
  });
  return [...quoted, "$f"].join(" ");
}

/** The newest x64 signtool of the installed Windows SDKs, or RIG_SIGNTOOL. */
export function findSigntool(env: Env): string {
  if (env.RIG_SIGNTOOL) return env.RIG_SIGNTOOL;
  const kits = join(
    env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
    "Windows Kits",
    "10",
    "bin",
  );
  const versions = (existsSync(kits) ? readdirSync(kits) : [])
    .filter((v) => /^10\./.test(v) && existsSync(join(kits, v, "x64", "signtool.exe")))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const newest = versions.at(-1);
  if (!newest)
    throw new Error("signtool.exe not found: install the Windows SDK or set RIG_SIGNTOOL.");
  return join(kits, newest, "x64", "signtool.exe");
}

/** 1.0.128 runs on .NET 8 or newer; 1.0.151 needs .NET 10. */
const CLIENT = {
  version: "1.0.128",
  sha256: "74bd7d27e6ce1051409c38d9b46bc8df0400ecd643d51ffbf2ac00869061e40b",
};

/** Microsoft's signing client for signtool: fetched once into `cache`, checked against its pin. */
async function signingClient(cache: string, env: Env, run: Run): Promise<string> {
  const dir = join(cache, `artifact-signing-${CLIENT.version}`);
  const dlib = join(dir, "bin", "x64", "Azure.CodeSigning.Dlib.dll");
  const done = join(dir, ".complete");
  if (existsSync(done)) return dlib;
  const id = "microsoft.artifactsigning.client";
  const url = `https://api.nuget.org/v3-flatcontainer/${id}/${CLIENT.version}/${id}.${CLIENT.version}.nupkg`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== CLIENT.sha256) throw new Error(`${url}: sha256 is ${sha256}, not the pinned one.`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const pkg = join(dir, "client.zip");
  writeFileSync(pkg, bytes);
  // Windows' own tar reads zip files; the one Git brings does not.
  const tar = join(env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  const out = run([tar, "-xf", pkg, "-C", dir]);
  if (out.exitCode !== 0 || !existsSync(dlib)) {
    throw new Error(`Unpacking the signing client failed: ${out.stderr.trim()}`);
  }
  rmSync(pkg);
  writeFileSync(done, "");
  return dlib;
}

export interface WinSigner {
  /** The whole signtool command, without the file. */
  command: string[];
  sign(file: string): void;
  verify(file: string): void;
}

/** Gets signtool (and for Azure the client and `metadata.json` in `workDir`) ready. */
export async function winSigner(
  signing: WinSigning,
  deps: { env: Env; cache: string; workDir: string; run: Run; log: (line: string) => void },
): Promise<WinSigner> {
  const { env, run, log } = deps;
  const signtool = findSigntool(env);
  let azure: { dlib: string; metadata: string } | undefined;
  if (signing.kind === "azure") {
    const metadata = join(deps.workDir, "metadata.json");
    writeFileSync(metadata, JSON.stringify(azureMetadata(signing)));
    azure = { dlib: await signingClient(deps.cache, env, run), metadata };
  }
  const command = [signtool, ...signArgs(signing, azure)];
  const must = (cmd: string[], what: string) => {
    const out = run(cmd);
    if (out.exitCode !== 0) {
      throw new Error(
        `${what} failed (exit ${out.exitCode}): ${`${out.stderr}\n${out.stdout}`.trim()}`,
      );
    }
  };
  const verify = (file: string) => {
    if (signing.kind === "store" && signing.untrusted) {
      log(`${basename(file)}: signed, trust not checked (RIG_WIN_SIGN_UNTRUSTED=1).`);
      return;
    }
    // /pa: the policy Windows uses for programs. /tw: a missing timestamp is a warning, exit 2.
    must([signtool, "verify", "/pa", "/tw", file], `Verifying ${basename(file)}`);
    log(`${basename(file)}: signature verified.`);
  };
  return {
    command,
    verify,
    sign(file) {
      must([...command, file], `Signing ${basename(file)}`);
      verify(file);
    },
  };
}

/**
 * Copies the target's OpenTUI package entry and DLL to `dir` and signs the DLL copy, which the
 * binary embeds (buildConfig's `opentuiDir`): it is unpacked and loaded at run time, where Smart App
 * Control checks it like any other.
 */
export function prepareSignedOpentuiDll(
  target: Target,
  root: string,
  dir: string,
  signer: WinSigner,
): void {
  for (const name of ["index.bun.js", "opentui.dll"]) {
    copyFileSync(join(root, "node_modules", target.opentui, name), join(dir, name));
  }
  signer.sign(join(dir, "opentui.dll"));
}
