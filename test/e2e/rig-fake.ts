#!/usr/bin/env bun
/**
 * E2E entry: the real boot path (renderer, console routing, shutdown) with a test agent instead of
 * the adapter. RIG_E2E_SCENARIO picks a recorded fixture, or `stdio` for the stand-in agent as a
 * real child process (tagged with RIG_E2E_TAG so tests can find it). Starts preload-first like
 * src/main.ts, so tests can run Rig from any directory.
 */
import "@opentui/solid/preload";
import { join } from "node:path";
import type { FixtureName } from "../support/fixtures.ts";

const { launchAdapter } = await import("../../src/acp/client.ts");
const { boot } = await import("../../src/app/boot.tsx");
const { FAKE_SESSION, FakeAgent, fakeFromFixture } = await import("../support/fake-agent.ts");
const { fakeRunner } = await import("../support/fake-runner.ts");

const cwd = process.cwd();
const scenario = process.env.RIG_E2E_SCENARIO ?? "normal-turn";
const stdioAgent = join(import.meta.dir, "..", "support", "scripts", "stdio-agent.ts");

// RIG_E2E_NEW_SESSION_ID: the id `session/new` answers with, so a restart test can make one run's
// session match the id a later run's fixture replays under.
const newSessionAs = process.env.RIG_E2E_NEW_SESSION_ID;
const newSession = (sessionId: string) => ({
  newSession: { response: { sessionId, configOptions: [] } },
});

// `fresh-start`: a turn that finishes its task list, the starter-prompt reply, then the reply to
// that prompt in the fresh session.
const update = (u: unknown) => ({
  kind: "update" as const,
  data: { sessionId: FAKE_SESSION, update: u },
});
const say = (text: string, messageId: string) =>
  update({ sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } });
const freshStartAgent = () =>
  new FakeAgent({
    turns: [
      {
        steps: [
          update({
            sessionUpdate: "plan",
            entries: [{ content: "Build the widget", status: "completed", priority: "medium" }],
          }),
          say("Widget built.", "m1"),
        ],
      },
      { steps: [say("Continue the widget: write its docs next.", "m2")] },
      { steps: [say("Starting on the docs.", "m3")] },
    ],
  });

// `your-move`: a reply ending in a Your move block. `slow-tool`: a tool call that never finishes.
const yourMoveAgent = () =>
  new FakeAgent({
    turns: [
      {
        steps: [say("Pushed.\n\nYour move:\n1. Run `rig` in a new pane\n2. Check the band", "m1")],
      },
    ],
  });
const slowToolAgent = () =>
  new FakeAgent({
    turns: [
      {
        steps: [
          update({
            sessionUpdate: "tool_call",
            toolCallId: "t1",
            title: "git push",
            kind: "execute",
            status: "in_progress",
          }),
          { kind: "pause" },
        ],
      },
    ],
  });

const launch =
  scenario === "fresh-start"
    ? freshStartAgent().launch
    : scenario === "your-move"
      ? yourMoveAgent().launch
      : scenario === "slow-tool"
        ? slowToolAgent().launch
        : scenario === "stdio"
          ? launchAdapter({
              cwd,
              command: {
                command: process.execPath,
                args: [stdioAgent, `--e2e-tag=${process.env.RIG_E2E_TAG ?? ""}`],
              },
            })
          : fakeFromFixture(scenario as FixtureName, newSessionAs ? newSession(newSessionAs) : {})
              .launch;

// RIG_E2E_LOCAL=hang: a local agent whose first turn never produces anything.
const localAgent =
  process.env.RIG_E2E_LOCAL === "hang"
    ? new FakeAgent({
        turns: [{ steps: [{ kind: "pause" }] }, { steps: [] }],
        ignoreCancel: true,
      })
    : fakeFromFixture("local-profile");

// A canned observer and local server, so e2e never starts a real llama-server.
const runner = fakeRunner();
await boot({
  launch,
  launchLocal: () => localAgent.launch,
  cwd,
  env: process.env,
  runner,
});
