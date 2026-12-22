import { describe, expect, test } from "bun:test";
import {
  addToChangelog,
  bumpFor,
  type Commit,
  changelogEntry,
  LOG_FORMAT,
  nextVersion,
  parseLog,
  planRelease,
  withVersion,
} from "../../../scripts/release-lib.ts";

const commit = (subject: string, body = ""): Commit => ({ hash: "abc1234", subject, body });

describe("parseLog", () => {
  test("reads hash, subject and a many-line body per commit", () => {
    const log = "a1\x1ffeat: one\x1fbody\n\nmore\n\x1e\nb2\x1ffix(ui): two\x1f\x1e\n";
    expect(parseLog(log)).toEqual([
      { hash: "a1", subject: "feat: one", body: "body\n\nmore" },
      { hash: "b2", subject: "fix(ui): two", body: "" },
    ]);
    expect(parseLog("")).toEqual([]);
    expect(LOG_FORMAT).toBe("%h%x1f%s%x1f%b%x1e");
  });
});

describe("bumpFor", () => {
  test.each([
    [["fix: a", "docs: b"], "patch"],
    [["perf(ui): a"], "patch"],
    [["fix: a", "feat(hud): b"], "minor"],
    [["feat: a", "fix!: b"], "major"],
    [["refactor(acp)!: a"], "major"],
    [["docs: a", "test: b", "chore: c", "feature creep"], undefined],
    [[], undefined],
  ] as const)("%j -> %p", (subjects, bump) => {
    expect(bumpFor(subjects.map((s) => commit(s)))).toBe(bump);
  });

  test("a BREAKING CHANGE footer is major; the words inside a sentence are not", () => {
    expect(bumpFor([commit("fix: a", "why\n\nBREAKING CHANGE: config moved")])).toBe("major");
    expect(bumpFor([commit("fix: a", "this is no BREAKING CHANGE: really")])).toBe("patch");
  });
});

describe("nextVersion", () => {
  test("raises one part and clears the ones after it", () => {
    expect(nextVersion("1.2.3", "patch")).toBe("1.2.4");
    expect(nextVersion("1.2.9", "minor")).toBe("1.3.0");
    expect(nextVersion("1.2.3", "major")).toBe("2.0.0");
  });

  test("refuses a version that is not x.y.z", () => {
    expect(() => nextVersion("1.2", "patch")).toThrow('"1.2" is not a version like 1.2.3');
  });
});

describe("planRelease", () => {
  test("with no tag yet, releases package.json's own version", () => {
    expect(planRelease({ lastTag: undefined, current: "1.1.0", commits: [] })).toBe("1.1.0");
  });

  test("after a tag, counts on from the tag", () => {
    const commits = [commit("feat: a")];
    expect(planRelease({ lastTag: "v1.1.0", current: "1.1.0", commits })).toBe("1.2.0");
  });

  test("nothing a user would notice: no release", () => {
    const commits = [commit("docs: a")];
    expect(planRelease({ lastTag: "v1.1.0", current: "1.1.0", commits })).toBeUndefined();
  });

  test("stops when package.json and the last tag disagree", () => {
    expect(() =>
      planRelease({ lastTag: "v1.1.0", current: "1.3.0", commits: [commit("fix: a")] }),
    ).toThrow("package.json says 1.3.0 but the last tag is v1.1.0");
  });
});

describe("changelog", () => {
  test("groups breaking changes, features and fixes, and leaves the rest out", () => {
    const entry = changelogEntry({
      version: "2.0.0",
      date: "2026-12-22",
      first: false,
      commits: [
        commit("feat(hud): show the version"),
        commit("fix: a crash"),
        commit("feat!: drop the old config"),
        commit("docs: words"),
      ],
    });
    expect(entry).toBe(
      [
        "## v2.0.0 (2026-12-22)",
        "",
        "### Breaking",
        "",
        "- drop the old config (abc1234)",
        "",
        "### Added",
        "",
        "- hud: show the version (abc1234)",
        "",
        "### Fixed",
        "",
        "- a crash (abc1234)",
        "",
      ].join("\n"),
    );
  });

  test("the first release does not list the whole history", () => {
    const commits = [commit("feat: a")];
    expect(changelogEntry({ version: "1.1.0", date: "2026-12-22", first: true, commits })).toBe(
      "## v1.1.0 (2026-12-22)\n\nThe first versioned release.\n",
    );
  });

  test("a new entry goes above the older ones, under the title", () => {
    const one = addToChangelog(undefined, "## v1.1.0\n");
    expect(one).toBe("# Changelog\n\n## v1.1.0\n");
    expect(addToChangelog(one, "## v1.2.0\n")).toBe("# Changelog\n\n## v1.2.0\n\n## v1.1.0\n");
  });
});

test("withVersion changes the version line and nothing else", () => {
  const text = '{\n  "name": "rig",\n  "version": "1.1.0",\n  "x": { "version": "1.1.0" }\n}\n';
  expect(withVersion(text, "1.2.0")).toBe(
    '{\n  "name": "rig",\n  "version": "1.2.0",\n  "x": { "version": "1.1.0" }\n}\n',
  );
  expect(() => withVersion("{}", "1.2.0")).toThrow("no version in package.json");
});
