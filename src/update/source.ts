/** Where updates come from, and the key they must be signed with. */
import { UPDATE_KEY } from "./key.ts";
import { LIST_FILE, SIGNATURE_FILE } from "./list.ts";

export interface UpdateSource {
  /** Base64 SPKI; empty means no update can pass. */
  publicKey: string;
  /** The newest release's list and its signature. */
  list: string;
  signature: string;
  /** A file of one version's release. */
  file(version: string, name: string): string;
}

const RELEASES = "https://github.com/voidforgenz/rig/releases";

/** The page people download a version from. */
export const releasePage = (version: string): string => `${RELEASES}/tag/v${version}`;
export const LATEST_PAGE = `${RELEASES}/latest`;

const RELEASE: UpdateSource = {
  publicKey: UPDATE_KEY,
  list: `${RELEASES}/latest/download/${LIST_FILE}`,
  signature: `${RELEASES}/latest/download/${SIGNATURE_FILE}`,
  file: (version, name) => `${RELEASES}/download/v${version}/${name}`,
};

export function testSource(test: { url: string; key: string }): UpdateSource {
  return {
    publicKey: test.key,
    list: `${test.url}/${LIST_FILE}`,
    signature: `${test.url}/${SIGNATURE_FILE}`,
    file: (version, name) => `${test.url}/${version}/${name}`,
  };
}

/**
 * `RIG_UPDATE_TEST` is replaced while bundling. Only scripts/smoke-update.ts gives it a value; every
 * other build writes `undefined` there (scripts/build-lib.ts), so a released Rig holds no other
 * address or key, and nothing in its environment can give it one.
 */
export const UPDATE_SOURCE: UpdateSource =
  typeof RIG_UPDATE_TEST === "undefined" ? RELEASE : testSource(RIG_UPDATE_TEST);
