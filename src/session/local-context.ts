/**
 * The local profile's context size. The adapter's usage_update says 200000 whatever the model; the
 * real size is the one Rig's router preset gives every local model (`c = 65536`, runner presets), so
 * it is known without asking the server. Reported at `session_ready`, after a `null` that tells the
 * panel the adapter's size doesn't apply.
 */
import { LOCAL_CTX } from "../runner/presets.ts";
import type { EventLog } from "../state/event-log.ts";

export function createLocalContextWatch(opts: { log: EventLog }): { dispose(): void } {
  const { log } = opts;
  let disposed = false;

  const unsubscribe = log.subscribe((events) => {
    for (const e of events) {
      if (e.type !== "session_ready") continue;
      const sessionId = e.sessionId;
      // After this batch: every listener should see session_ready first.
      queueMicrotask(() => {
        if (disposed) return;
        log.append({ type: "context_size", sessionId, size: null });
        log.append({ type: "context_size", sessionId, size: LOCAL_CTX });
      });
    }
  });

  return {
    dispose() {
      disposed = true;
      unsubscribe();
    },
  };
}
