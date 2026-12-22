/** Who can reach the release keys. A change here is a change to signing: see docs/building.md. */
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

interface Step {
  name?: string;
  uses?: string;
  run?: string;
}
interface Workflow {
  on: Record<string, unknown>;
  permissions?: Record<string, string>;
  jobs: Record<
    string,
    { environment?: string; permissions?: Record<string, string>; steps: Step[] }
  >;
}

const dir = join(import.meta.dir, "..", "..", ".github", "workflows");
const workflows = readdirSync(dir).map((name) => ({
  name,
  text: readFileSync(join(dir, name), "utf8"),
}));
const parsed = (name: string) =>
  Bun.YAML.parse(workflows.find((w) => w.name === name)?.text ?? "") as Workflow;
const release = parsed("release.yml");

test("only the step that loads the Apple keys names a secret", () => {
  const users = workflows.flatMap(({ name }) =>
    Object.entries(parsed(name).jobs).flatMap(([job, { steps, ...rest }]) => [
      ...(JSON.stringify(rest).includes("secrets") ? [`${name} ${job}`] : []),
      ...steps
        .filter((s) => JSON.stringify(s).includes("secrets"))
        .map((s) => `${name} ${job}: ${s.name}`),
    ]),
  );
  expect(users).toEqual(["release.yml mac: Load the Apple keys"]);
  const named = release.jobs.mac?.steps.find((s) => s.name === "Load the Apple keys");
  expect(named?.run).not.toMatch(/set -[a-z]*x|\becho "?\$|\bcat\b|\btee\b/);
});

test("only the Mac job uses the protected environment, and only one job can write", () => {
  const jobs = Object.entries(release.jobs);
  expect(jobs.filter(([, j]) => j.environment).map(([name]) => name)).toEqual(["mac"]);
  expect(jobs.filter(([, j]) => j.permissions).map(([name, j]) => [name, j.permissions])).toEqual([
    ["attach", { contents: "write" }],
  ]);
  expect(release.permissions).toEqual({ contents: "read" });
});

test("nothing on GitHub signs an update: the key is only on the maintainer's Mac", () => {
  for (const { text } of workflows) {
    expect(text).not.toMatch(/update[:-]sign|update\.json|private.?key|RIG_UPDATE/i);
    const uses = text.split("\n").filter((line) => /update[:_-]key/i.test(line));
    expect(uses.every((line) => line.trim() === "- run: bun run update:key --check")).toBe(true);
  }
});

test("a release needs the public key in its source, and every system's app is shown to update", () => {
  const steps = (job: string) => release.jobs[job]?.steps.map((s) => s.run) ?? [];
  expect(steps("check")).toContain("bun run update:key --check");
  for (const job of ["build", "windows", "mac"])
    expect(steps(job)).toContain("bun run smoke:update");
});

test("a pull request can't start the release workflow, nor run with this repository's rights", () => {
  expect(Object.keys(release.on).sort()).toEqual(["release", "workflow_dispatch"]);
  for (const { text } of workflows) expect(text).not.toMatch(/pull_request_target|workflow_run/);
});

test("every outside action is pinned to a commit", () => {
  for (const { text } of workflows) {
    for (const [, action] of text.matchAll(/uses: (?!\.\/)(\S+)/g)) {
      expect(action).toMatch(/@[0-9a-f]{40}$/);
    }
  }
});
