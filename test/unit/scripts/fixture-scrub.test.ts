import { describe, expect, test } from "bun:test";
import { scrubFixture } from "../../../scripts/fixture-scrub.ts";

const opts = { home: "/Users/someone", sampleProject: "/Users/someone/.rig/sample-project" };

function line(kind: string, data: unknown, t = 1): string {
  return JSON.stringify({ t, kind, data });
}

describe("scrubFixture", () => {
  test("rewrites the sample project to /repo before the home dir", () => {
    const input = line("update", { cwd: "/Users/someone/.rig/sample-project/src/a.ts" });
    const out = scrubFixture(input, opts);
    expect(out.text).toContain('"/repo/src/a.ts"');
    expect(out.text).not.toContain("/Users/someone");
  });

  test("rewrites other home paths to /home/user", () => {
    const out = scrubFixture(line("update", { p: "/Users/someone/.claude/plans/x.md" }), opts);
    expect(out.text).toContain('"/home/user/.claude/plans/x.md"');
  });

  test("masks the login name outside paths, such as an `ls -l` owner column", () => {
    const out = scrubFixture(
      line("update", { stdout: "drwxr-xr-x@ - someone 2 Nov api\n-rw-r--r-- someone  x.ts" }),
      opts,
    );
    expect(out.text).not.toContain("someone");
    expect(out.text).toContain("- user 2 Nov api");
    expect(out.masked).toBe(2);
  });

  test("masks emails and secret-shaped tokens", () => {
    const out = scrubFixture(
      line("unhandled_notification", {
        email: "me@acme.test",
        org: "me@acme.test's Organization",
        key: "sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
        gh: "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
        aws: "AKIAABCDEFGHIJKLMNOP",
        auth: "Bearer abc.def-ghi",
      }),
      opts,
    );
    expect(out.text).not.toMatch(/acme|sk-ant-api03-a|ghp_A|AKIAA|abc\.def/);
    expect(out.text).toContain("user@example.com");
    expect(out.text).toContain("Bearer [REDACTED]");
    expect(out.masked).toBe(6);
  });

  test("drops stderr records and keeps the rest in order", () => {
    const input = [
      line("initialize", {}, 1),
      line("stderr", { text: "log" }, 2),
      line("exit", {}, 3),
    ].join("\n");
    const out = scrubFixture(`${input}\n`, opts);
    expect(
      out.text
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l).kind),
    ).toEqual(["initialize", "exit"]);
    expect(out.dropped).toBe(1);
  });

  test("output stays valid JSONL", () => {
    const input = [line("update", { a: '/Users/someone/x"y' }), "", line("exit", {})].join("\n");
    const out = scrubFixture(input, opts);
    for (const l of out.text.trim().split("\n")) expect(() => JSON.parse(l)).not.toThrow();
  });

  test("replaces the available command list with generic entries", () => {
    const input = line("update", {
      sessionId: "s",
      update: {
        sessionUpdate: "available_commands_update",
        availableCommands: [
          { name: "client-secret-skill", description: "Acme Corp work", input: null },
        ],
      },
    });
    const out = scrubFixture(input, opts);
    expect(out.text).not.toContain("Acme");
    const cmds = JSON.parse(out.text).data.update.availableCommands;
    expect(cmds.map((c: { name: string }) => c.name)).toEqual([
      "compact",
      "clear",
      "example-skill",
    ]);
  });

  test("trims agent choices to the current value plus generic ones, wherever config options appear", () => {
    const agent = {
      id: "agent",
      name: "Agent",
      type: "select",
      currentValue: "default",
      options: [
        { value: "default", name: "Default" },
        { value: "acme:prospect", name: "Acme prospect", description: "Acme Corp" },
      ],
    };
    const model = {
      id: "model",
      name: "Model",
      type: "select",
      currentValue: "opus",
      options: [{ value: "opus", name: "Opus" }],
    };
    const input = [
      line("new", { sessionId: "s", configOptions: [model, agent] }),
      line("update", {
        sessionId: "s",
        update: { sessionUpdate: "config_option_update", configOptions: [agent] },
      }),
    ].join("\n");
    const out = scrubFixture(input, opts);
    expect(out.text).not.toContain("Acme");
    const [first, second] = out.text
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(first.data.configOptions[0]).toEqual(model);
    const values = (o: { options: Array<{ value: string }> }) => o.options.map((c) => c.value);
    expect(values(first.data.configOptions[1])).toEqual(["default", "example-agent"]);
    expect(values(second.data.update.configOptions[0])).toEqual(["default", "example-agent"]);
  });

  test("rejects a line that is not JSON", () => {
    expect(() => scrubFixture("not json", opts)).toThrow(/line 1/);
  });
});
