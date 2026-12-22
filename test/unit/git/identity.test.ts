import { describe, expect, test } from "bun:test";
import { readIdentity } from "../../../src/git/identity.ts";
import type { GitRun } from "../../../src/platform/run.ts";

function fake(answers: Record<string, string>): GitRun {
  return async (args) => {
    const a = answers[args.join(" ")];
    if (a === "throw") throw new Error("no git");
    if (a === undefined || a === "fail") return { code: 1, stdout: "" };
    return { code: 0, stdout: a };
  };
}

describe("readIdentity", () => {
  test("name and email, trimmed", async () => {
    const id = await readIdentity(
      fake({ "config user.name": "Tess Tester\n", "config user.email": "tess@example.com\n" }),
    );
    expect(id).toEqual({ name: "Tess Tester", email: "tess@example.com", remotes: [] });
  });

  test("parses https, scp-form ssh and ssh:// remotes, deduped across fetch and push", async () => {
    const out = [
      "origin\thttps://github.com/tess/acme-api.git (fetch)",
      "origin\thttps://github.com/tess/acme-api.git (push)",
      "up\tgit@github.com:acme-org/widgets.git (fetch)",
      "up\tgit@github.com:acme-org/widgets (push)",
      "ci\tssh://git@git.example.com:2222/team/infra.git (fetch)",
      "tok\thttps://user:tok@gitlab.com/grp/proj (fetch)",
      "",
    ].join("\n");
    const id = await readIdentity(fake({ "remote -v": out }));
    expect(id.remotes).toEqual([
      { owner: "tess", repo: "acme-api" },
      { owner: "acme-org", repo: "widgets" },
      { owner: "team", repo: "infra" },
      { owner: "grp", repo: "proj" },
    ]);
  });

  test("failures and throws give empty parts", async () => {
    expect(await readIdentity(fake({}))).toEqual({ remotes: [] });
    expect(
      await readIdentity(
        fake({ "config user.name": "throw", "config user.email": "throw", "remote -v": "throw" }),
      ),
    ).toEqual({ remotes: [] });
  });

  test("blank config values are absent; unparseable remotes are skipped", async () => {
    const id = await readIdentity(
      fake({ "config user.name": "\n", "remote -v": "origin\t/local/path (fetch)\n" }),
    );
    expect(id).toEqual({ remotes: [] });
  });
});
