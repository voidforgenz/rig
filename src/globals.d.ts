/** Set to `true` by `scripts/build.ts` (Bun `define`); never defined when Rig runs from source. */
declare const RIG_COMPILED: boolean | undefined;

/** The commit a binary was built from, set by `scripts/build.ts`; not defined from source. */
declare const RIG_COMMIT: { hash: string; date: string } | undefined;

/** Another update address and key, for scripts/smoke-update.ts only (src/update/source.ts). */
declare const RIG_UPDATE_TEST: { url: string; key: string } | undefined;

// Files imported `with { type: "file" }`: Bun gives their path (embedded in a compiled binary).
declare module "*.wasm" {
  const path: string;
  export default path;
}

declare module "*.scm" {
  const path: string;
  export default path;
}

declare module "*.md" {
  const path: string;
  export default path;
}
