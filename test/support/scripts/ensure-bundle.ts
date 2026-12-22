// Test helper: unpacks the fake bundle in argv[3] into the home in argv[2], as if embedded, and
// prints the folder it returns. Several of these at once exercise the rename race.
import { ensureBundle } from "../../../src/bundle/unpack.ts";
import { fakeFiles } from "./fake-bundle.ts";

const [home, dir] = process.argv.slice(2) as [string, string];
console.log(ensureBundle({ home, files: fakeFiles(dir), sourceDir: dir, embedded: () => true }));
