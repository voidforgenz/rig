/**
 * A stand-in Rig without a screen, compiled by smoke-update.ts: the real updater and supervisor, with
 * a log line where Rig would draw. It is what Windows runners, which have no pseudo-terminal, update
 * from and to. `RIG_SMOKE_BROKEN` makes the version that never starts.
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { superviseMain } from "../src/app/supervisor.ts";
import { versionLine } from "../src/platform/build-info.ts";
import { VERSION } from "../src/platform/version.ts";
import { endTrial, realExe } from "../src/update/folder.ts";
import { createInstaller } from "../src/update/installer.ts";
import { NOTE_VAR, noteText } from "../src/update/note.ts";
import { createUpdater } from "../src/update/updater.ts";

declare const RIG_SMOKE_BROKEN: boolean;

const home = process.env.RIG_HOME ?? "";
const log = (line: string) => appendFileSync(join(home, "smoke.log"), `${VERSION} ${line}\n`);

if (process.argv.includes("--version")) {
  console.log(versionLine(VERSION, undefined));
} else if (process.env.RIG_SUPERVISED !== "1") {
  const installer = createInstaller({ home, current: VERSION, mode: () => "auto" });
  process.exit(await superviseMain([], installer));
} else if (RIG_SMOKE_BROKEN) {
  log("broke");
  process.exit(3);
} else {
  log(`started: ${noteText(process.env[NOTE_VAR]) ?? "-"}`);
  endTrial(home, realExe(process.execPath));
  const done = Promise.withResolvers<string>();
  const updater = createUpdater({
    home,
    current: VERSION,
    mode: "auto",
    supervisor: process.ppid,
    log,
    onChange: ({ progress }) => {
      if (!["idle", "checking", "downloading"].includes(progress.phase)) {
        done.resolve(JSON.stringify(progress));
      }
    },
  });
  log(`checked: ${await done.promise}, ${updater.others()} others`);
  updater.stop();
  process.exit(0);
}
