import { describe, expect, test } from "bun:test";
import { LOCAL_CTX } from "../../../src/runner/presets.ts";
import { createLocalContextWatch } from "../../../src/session/local-context.ts";
import { createEventLog } from "../../../src/state/event-log.ts";
import type { RigEventBody } from "../../../src/state/events.ts";

const SID = "s";
const ready: RigEventBody = { type: "session_ready", sessionId: SID, configOptions: [] };
const settle = () => Bun.sleep(1);

function setup() {
  const log = createEventLog();
  const watch = createLocalContextWatch({ log });
  const sizes = () => log.all().flatMap((e) => (e.type === "context_size" ? [e.size] : []));
  return { log, watch, sizes };
}

describe("local context size", () => {
  test("session_ready: says the adapter's size doesn't apply, then the preset's 65536", async () => {
    const w = setup();
    w.log.append(ready);
    await settle();
    expect(LOCAL_CTX).toBe(65_536);
    expect(w.sizes()).toEqual([null, 65_536]);
  });

  test("no notice about context, whatever the size", async () => {
    const w = setup();
    w.log.append(ready);
    await settle();
    expect(w.log.all().filter((e) => e.type === "notice")).toHaveLength(0);
  });

  test("a restart's session_ready says it again, since reducers were reset", async () => {
    const w = setup();
    w.log.append(ready);
    await settle();
    w.log.append({ type: "session_reset", sessionId: SID, reason: "restart" });
    w.log.append(ready);
    await settle();
    expect(w.sizes()).toEqual([null, 65_536, null, 65_536]);
  });

  test("the size event follows session_ready, never precedes it", async () => {
    const w = setup();
    w.log.append(ready);
    await settle();
    expect(w.log.all().map((e) => e.type)).toEqual([
      "session_ready",
      "context_size",
      "context_size",
    ]);
  });

  test("after dispose nothing more is reported", async () => {
    const w = setup();
    w.watch.dispose();
    w.log.append(ready);
    await settle();
    expect(w.sizes()).toEqual([]);
  });
});
