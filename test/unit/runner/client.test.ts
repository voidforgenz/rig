import { afterEach, describe, expect, test } from "bun:test";
import { createLlamaClient, RunnerError } from "../../../src/runner/client.ts";
import { type FakeLlamaServer, fakeLlamaServer } from "../../support/fake-llama-server.ts";

let fake: FakeLlamaServer | undefined;
const start = (opts: { key?: string } = { key: "k" }) => {
  fake = fakeLlamaServer(opts);
  return { fake, client: createLlamaClient({ baseUrl: fake.baseUrl, apiKey: "k" }) };
};
afterEach(() => {
  fake?.stop();
  fake = undefined;
});

const chatReq = { model: "observer", system: "sys", user: "window", format: { type: "object" } };

describe("chat", () => {
  test("returns the first choice's content", async () => {
    const { fake, client } = start();
    fake.replies = ['{"a":1}'];
    expect(await client.chat(chatReq)).toBe('{"a":1}');
  });

  test("posts model, schema, thinking off, temperature 0 and the bearer key, with no tools", async () => {
    const { fake, client } = start();
    await client.chat(chatReq);
    const sent = fake.requests[0];
    expect(sent?.path).toBe("/v1/chat/completions");
    expect(sent?.auth).toBe("Bearer k");
    expect(sent?.model).toBe("observer");
    expect(sent?.body).toEqual({
      model: "observer",
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "window" },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: "observer", schema: { type: "object" } },
      },
      temperature: 0,
      chat_template_kwargs: { enable_thinking: false },
    });
  });

  test("an HTTP error's message surfaces", async () => {
    const { fake, client } = start();
    fake.failWith = { status: 400, message: "model 'x' not found" };
    const error = (await client.chat(chatReq).catch((e: unknown) => e)) as RunnerError;
    expect(error).toBeInstanceOf(RunnerError);
    expect(error.kind).toBe("http");
    expect(error.message).toBe("model 'x' not found");
  });

  test("a wrong key is an http error", async () => {
    const { fake } = start();
    const bad = createLlamaClient({ baseUrl: fake.baseUrl, apiKey: "nope" });
    const error = (await bad.chat(chatReq).catch((e: unknown) => e)) as RunnerError;
    expect(error.kind).toBe("http");
    expect(error.message).toBe("Invalid API Key");
  });

  test("a reply that never comes times out", async () => {
    const { fake, client } = start();
    fake.hang = true;
    const error = (await client
      .chat({ ...chatReq, timeoutMs: 30 })
      .catch((e: unknown) => e)) as RunnerError;
    expect(error.kind).toBe("timeout");
  });

  test("connection refused is 'offline'", async () => {
    const client = createLlamaClient({ baseUrl: "http://127.0.0.1:1", apiKey: "k" });
    const error = (await client.chat(chatReq).catch((e: unknown) => e)) as RunnerError;
    expect(error).toBeInstanceOf(RunnerError);
    expect(error.kind).toBe("offline");
  });

  test("a reply without content is 'bad_response'", async () => {
    const { fake, client } = start();
    fake.rawChatBody = { choices: [{ message: {} }] };
    const error = (await client.chat(chatReq).catch((e: unknown) => e)) as RunnerError;
    expect(error.kind).toBe("bad_response");
  });

  test("a reply with no choices is 'bad_response'", async () => {
    const { fake, client } = start();
    fake.rawChatBody = { choices: [] };
    const error = (await client.chat(chatReq).catch((e: unknown) => e)) as RunnerError;
    expect(error.kind).toBe("bad_response");
  });
});

describe("models", () => {
  test("lists ids with their status value", async () => {
    const { fake, client } = start();
    fake.models = { observer: "loaded", coder: "unloaded" };
    expect(await client.models()).toEqual([
      { id: "observer", status: "loaded" },
      { id: "coder", status: "unloaded" },
    ]);
    expect(fake.requests[0]?.path).toBe("/models");
    expect(fake.requests[0]?.auth).toBe("Bearer k");
  });

  test("a body that isn't a model list is 'bad_response'", async () => {
    const { fake, client } = start();
    fake.rawModelsBody = { data: [{ id: "x" }] };
    const error = (await client.models().catch((e: unknown) => e)) as RunnerError;
    expect(error.kind).toBe("bad_response");
  });
});
