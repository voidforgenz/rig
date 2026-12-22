import { testRender } from "@opentui/solid";
import { emptyDictionary } from "../src/privacy/redact.ts";
import { createEventLog } from "../src/state/event-log.ts";
import type { RigEventBody } from "../src/state/events.ts";
import type { RigActions } from "../src/ui/actions.ts";
import { App } from "../src/ui/app.tsx";
import { createSessionView } from "../src/ui/session-view.ts";
import { createTabsModel } from "../src/ui/tabs-model.ts";
import { createTheme } from "../src/ui/theme/theme.ts";

const SID = "bench";

const noop: RigActions = {
  prompt() {},
  takeBack: async () => undefined,
  sendNow: async () => undefined,
  attachPaths: async () => [],
  attachClipboard: async () => undefined,
  notice() {},
  imageOf: () => undefined,
  cancel() {},
  respondPermission() {},
  answerQuestion() {},
  relaunch() {},
  setConfigOption() {},
  newTab() {},
  resume() {},
  listSessions: async () => [],
  listRuns: async () => [],
  restoreRun() {},
  restoreTab() {},
  freshStartFrom() {},
  freshStartFromSession() {},
  closeFreshStart() {},
  showRecap() {},
  closeTab() {},
  clear() {},
  handoffDraft: async () => "",
  continueWith() {},
  localModels: async () => ({ models: [], preferred: "" }),
  openLocal() {},
  switchLocalModel() {},
  pressCtrlC: () => "armed",
  quit() {},
  reload() {},
  trustProjectConfig: () => false,
  saveNotes() {},
  openUrl() {},
};

/** The real App over a real-time (coalescing) session view, on a 120×40 test renderer. */
export async function mountBench(opts: { items: number; active?: boolean }) {
  const log = createEventLog();
  log.append({ type: "session_ready", sessionId: SID, configOptions: [] });
  const bodies: RigEventBody[] = [];
  for (let i = 0; i < opts.items; i++) {
    bodies.push(
      i % 3 === 0
        ? { type: "user_prompt", sessionId: SID, text: `prompt ${i}` }
        : i % 3 === 1
          ? {
              type: "tool_call",
              sessionId: SID,
              toolCallId: `t${i}`,
              title: `Read src/file-${i}.ts`,
              status: "completed",
            }
          : { type: "turn_end", sessionId: SID, stopReason: "cancelled" },
    );
  }
  log.appendAll(bodies);
  const view = createSessionView(log, { sessionId: SID });
  const tabs = createTabsModel({ onWaitingStart() {} });
  tabs.add("bench", log, view);
  if (opts.active === false) {
    // A second, active tab puts the bench tab in the background.
    const other = createEventLog();
    tabs.add("front", other, createSessionView(other));
  }
  const theme = createTheme("dark", "truecolor");
  const setup = await testRender(
    () => (
      <App
        tabs={tabs}
        theme={theme}
        project="bench"
        actions={noop}
        redact={{
          initial: { on: false, switches: ["me"] },
          recovered: false,
          dictionary: emptyDictionary(),
          save: () => {},
        }}
      />
    ),
    { width: 120, height: 40, exitOnCtrlC: false },
  );
  await setup.renderOnce();
  return {
    sid: SID,
    log,
    view,
    setup,
    dispose: async () => {
      view.dispose();
      await setup.dispose();
    },
  };
}
