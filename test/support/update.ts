import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appName, finishStaged } from "../../src/update/folder.ts";
import { thisSystem, type UpdateFile } from "../../src/update/list.ts";
import { testSource } from "../../src/update/source.ts";

/** A throwaway signing key: the public half as Rig holds it, and a signer. */
export function testKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    sign: (text: string) => sign(null, Buffer.from(text), privateKey).toString("base64"),
  };
}

export const sha256 = (data: string | Uint8Array) =>
  createHash("sha256").update(data).digest("hex");

export const testFile = (more: Partial<UpdateFile> = {}): UpdateFile => ({
  archive: "rig-test.tar.gz",
  sha256: "a".repeat(64),
  size: 10,
  app: "b".repeat(64),
  ...more,
});

/** A stand-in for a built Rig: a script that knows its version. */
export const fakeApp = (version: string) => `#!/bin/sh\necho "rig ${version}"\n`;

const servers: Array<{ stop(force: boolean): void }> = [];
export const stopServers = () => {
  for (const server of servers.splice(0)) server.stop(true);
};

/** A release on a local server, signed with a throwaway key, and wrong in the ways asked for. */
export function releaseServer(o: {
  version: string;
  app?: string;
  /** What the list says the app's hash is, when not the truth. */
  appHash?: string;
  /** The app's path in the archive. */
  inside?: string;
  missing?: readonly string[];
  change?: Record<string, (body: Buffer) => Buffer | string>;
  status?: number;
  /** This path answers but never finishes. */
  hang?: string;
}) {
  const key = testKey();
  const app = o.app ?? fakeApp(o.version);
  const dir = mkdtempSync(join(tmpdir(), "rig-release-"));
  const inside = o.inside ?? "rig-test/rig";
  mkdirSync(join(dir, "rig-test"));
  writeFileSync(join(dir, inside), app, { mode: 0o755 });
  Bun.spawnSync(["tar", "-czf", "rig-test.tar.gz", "rig-test"], {
    cwd: dir,
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  const archive = readFileSync(join(dir, "rig-test.tar.gz"));
  rmSync(dir, { recursive: true });
  const list = JSON.stringify({
    v: 1,
    version: o.version,
    files: {
      [thisSystem()]: testFile({
        sha256: sha256(archive),
        size: archive.length,
        app: o.appHash ?? sha256(app),
      }),
    },
  });
  const bodies: Record<string, Buffer> = {
    "/update.json": Buffer.from(list),
    "/update.json.sig": Buffer.from(key.sign(list)),
    [`/${o.version}/rig-test.tar.gz`]: archive,
  };
  const requests: Array<{ path: string; headers: Record<string, string> }> = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      requests.push({ path, headers: Object.fromEntries(request.headers) });
      if (o.status) return new Response("", { status: o.status });
      const body = bodies[path];
      if (!body || o.missing?.includes(path)) return new Response("", { status: 404 });
      if (o.hang === path) {
        return new Response(
          new ReadableStream({ start: (c) => c.enqueue(new Uint8Array(body.subarray(0, 5))) }),
        );
      }
      return new Response(new Uint8Array(Buffer.from(o.change?.[path]?.(body) ?? body)));
    },
  });
  servers.push(server);
  const source = testSource({ url: `http://127.0.0.1:${server.port}`, key: key.publicKey });
  return { source, requests, archive, key };
}

export const newHome = () => mkdtempSync(join(tmpdir(), "rig-update-"));

/** Puts a checked download in `home`, as `stage` leaves it. */
export function putStaged(
  home: string,
  o: { version: string; by?: "auto" | "user"; app?: string; key?: ReturnType<typeof testKey> },
) {
  const key = o.key ?? testKey();
  const app = o.app ?? fakeApp(o.version);
  const text = JSON.stringify({
    v: 1,
    version: o.version,
    files: { [thisSystem()]: testFile({ app: sha256(app) }) },
  });
  const dir = join(home, "updates", o.version);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, appName(process.platform)), app, { mode: 0o755 });
  finishStaged(dir, { text, signature: key.sign(text) }, o.by ?? "auto");
  return { publicKey: key.publicKey, dir };
}
