// Test helper: a minimal ACP agent over stdio, to exercise the real spawn + ndjson path.
// Prompt "crash" exits the process mid-turn; any other prompt sends one unknown update kind and
// one text chunk.
import { Readable, Writable } from "node:stream";
import { agent, ndJsonStream } from "@agentclientprotocol/sdk/unstable";

const SESSION = "stdio-session";
console.error("stdio agent started");

agent({ name: "stdio-agent" })
  .onRequest("initialize", () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true } }))
  .onRequest("session/new", () => ({ sessionId: SESSION, configOptions: [] }))
  .onRequest("session/prompt", async ({ params, client }) => {
    const first = params.prompt[0];
    const text = first?.type === "text" ? first.text : "";
    if (text === "crash") {
      console.error("crashing on purpose");
      process.exit(1);
    }
    await client.notify("session/update", {
      sessionId: SESSION,
      update: { sessionUpdate: "brand_new_kind" },
    } as never);
    await client.notify("session/update", {
      sessionId: SESSION,
      update: {
        sessionUpdate: "agent_message_chunk",
        messageId: "m1",
        content: { type: "text", text: `echo ${text}` },
      },
    });
    return { stopReason: "end_turn" };
  })
  .connect(
    ndJsonStream(
      Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
      Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
    ),
  );
