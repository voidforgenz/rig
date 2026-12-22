/** Rig's version, from package.json; `bun run release` raises it. Built into the binary. */
import { version } from "../../package.json";

export const VERSION: string = version;
