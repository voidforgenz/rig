import { describe, expect, test } from "bun:test";
import { VERSION } from "../../../src/platform/version.ts";
import type { RigEventBody } from "../../../src/state/events.ts";
import { nearest256 } from "../../../src/ui/theme/theme.ts";
import { mountApp, permission, SID } from "../../support/ui.tsx";

/** A busy moment: prompt, tools, a finished reply, two subagents, context use, a permission. */
const SCENE: RigEventBody[] = [
  { type: "user_prompt", sessionId: SID, text: "refactor the auth hook to use the session store" },
  {
    type: "tool_call",
    sessionId: SID,
    toolCallId: "t1",
    title: "Read src/auth/useAuth.ts",
    status: "completed",
  },
  {
    type: "message_chunk",
    sessionId: SID,
    role: "agent",
    messageId: "m1",
    text: "The hook reads tokens straight from storage. I'll move it onto `SessionStore`.",
  },
  {
    type: "tool_call",
    sessionId: SID,
    toolCallId: "t2",
    title: "Edit src/auth/useAuth.ts",
    status: "completed",
    content: [
      { type: "diff", path: "src/auth/useAuth.ts", oldText: "a\nb\n", newText: "a\nc\nd\n" },
    ],
  },
  {
    type: "subagent",
    sessionId: SID,
    childSessionId: "c1",
    title: "find session store usages",
    agentType: "explore",
    state: "running",
  },
  {
    type: "tool_call",
    sessionId: "c1",
    toolCallId: "c1t",
    title: "Grep sessionStore",
    status: "in_progress",
  },
  {
    type: "subagent",
    sessionId: SID,
    childSessionId: "c2",
    title: "refresh-token edge cases",
    agentType: "review",
    state: "running",
  },
  {
    type: "subagent",
    sessionId: SID,
    childSessionId: "c2",
    state: "idle",
    stopReason: "end_turn",
  },
  { type: "usage", sessionId: SID, used: 610_000, size: 1_000_000 },
  { type: "turn_end", sessionId: SID, stopReason: "end_turn" },
  permission(),
];

const SIZES = [
  [80, 24],
  [120, 40],
  [200, 50],
] as const;

function toHex(rgba: { buffer: ArrayLike<number> }): string | undefined {
  const b = rgba.buffer;
  if ((b[3] ?? 0) === 0) return undefined;
  return `#${[b[0], b[1], b[2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`;
}

describe("layout snapshots", () => {
  for (const depth of ["truecolor", "256"] as const) {
    for (const [width, height] of SIZES) {
      test(`${width}×${height} ${depth}`, async () => {
        const { setup, frameWhere } = await mountApp({
          width,
          height,
          depth,
          events: SCENE,
          build: { commit: { hash: "a1b2c3d", date: "2026-12-22" }, claude: "2.1.354" },
        });
        const frame = await frameWhere((f) => f.includes("SessionStore"));
        const colours = new Set<string>();
        for (const line of setup.captureSpans().lines) {
          for (const span of line.spans) {
            for (const hex of [toHex(span.fg), toHex(span.bg)]) if (hex) colours.add(hex);
          }
        }
        if (depth === "256") {
          for (const hex of colours)
            expect({ hex, snapped: nearest256(hex) }).toEqual({ hex, snapped: hex });
        }
        // A release must not change the snapshots, whatever its version's length.
        const steady = frame
          .replace(new RegExp(`RIG v${VERSION} +(?=a1b2c3d)`), "RIG vX.Y.Z   ")
          .replace(/· 22 Dec +(?=CLAUDE)/, "· 22 Dec   ");
        expect(steady).toMatchSnapshot();
        expect([...colours].sort()).toMatchSnapshot();
      });
    }
  }
});
