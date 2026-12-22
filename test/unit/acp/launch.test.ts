import { expect, test } from "bun:test";
import { join } from "node:path";
import { launchAdapter } from "../../../src/acp/client.ts";
import { createSessionController, FAILURE_COPY } from "../../../src/session/controller.ts";
import { createEventLog } from "../../../src/state/event-log.ts";

const script = join(import.meta.dir, "..", "..", "support", "scripts", "stdio-agent.ts");

test("real stdio launch: prompt, unknown update kept visible, crash reported", async () => {
  const log = createEventLog();
  const controller = createSessionController({
    log,
    cwd: import.meta.dir,
    launch: launchAdapter({
      cwd: import.meta.dir,
      command: { command: process.execPath, args: [script] },
    }),
  });

  await controller.start();
  expect(controller.status).toBe("ready");
  expect(controller.sessionId).toBe("stdio-session");

  await controller.prompt("hi");
  const types = log.all().map((e) => e.type);
  expect(types).toContain("unrecognised");
  expect(log.all().find((e) => e.type === "unrecognised")).toMatchObject({
    source: "session/update:brand_new_kind",
  });
  expect(log.all().find((e) => e.type === "message_chunk")).toMatchObject({ text: "echo hi" });
  expect(types.at(-1)).toBe("turn_end");

  await controller.prompt("crash");
  const deadline = Date.now() + 5000;
  while (controller.status !== "stopped" && Date.now() < deadline) await Bun.sleep(20);
  const failure = log.all().find((e) => e.type === "failure");
  expect(failure).toMatchObject({ kind: "adapter_stopped", message: FAILURE_COPY.adapterStopped });
  expect((failure as { detail?: string }).detail).toContain("exit code 1");
  expect((failure as { detail?: string }).detail).toContain("crashing on purpose");

  await controller.shutdown();
}, 15000);
