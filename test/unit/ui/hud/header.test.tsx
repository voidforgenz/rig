import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import type { GitStatus } from "../../../../src/git/status.ts";
import type { Tab, TabsState } from "../../../../src/state/tabs.ts";
import type { WaitingState } from "../../../../src/state/waiting.ts";
import { gitSummary, Header } from "../../../../src/ui/hud/header.tsx";
import { GUTTER } from "../../../../src/ui/theme/spacing.ts";
import { createTheme } from "../../../../src/ui/theme/theme.ts";
import { ThemeContext } from "../../../../src/ui/theme/theme-context.ts";
import { mountApp } from "../../../support/ui.tsx";

/** The blank cells the header keeps at each end. */
const LEAD = " ".repeat(GUTTER);
const theme = createTheme("dark", "truecolor");
const base: GitStatus = { branch: "main", detached: false, files: 5, added: 120, deleted: 34 };
const clean: GitStatus = { branch: "main", detached: false, files: 0, added: 0, deleted: 0 };

const tab = (id: string, title: string, extra: Partial<Tab> = {}): Tab => ({
  id,
  title,
  profile: "default",
  status: "idle",
  unseen: false,
  ...extra,
});

async function row(
  tabs: Tab[],
  opts: {
    width?: number;
    git?: GitStatus;
    waiting?: Record<string, WaitingState>;
    progress?: string;
  } = {},
) {
  const state: TabsState = { tabs, activeId: tabs[0]?.id };
  const setup = await testRender(
    () => (
      <ThemeContext.Provider value={theme}>
        <Header
          tabs={state}
          waiting={opts.waiting ?? {}}
          frame={0}
          motion={false}
          project="acme-shop"
          git={opts.git}
          progress={opts.progress}
        />
      </ThemeContext.Provider>
    ),
    { width: opts.width ?? 100, height: 3 },
  );
  await setup.renderOnce();
  return setup.captureCharFrame().split("\n");
}

const permission: Record<string, WaitingState> = {
  a: {
    requests: [
      { kind: "permission", sessionId: "s", toolCallId: "t", title: "Edit", at: 0, seq: 0 },
    ],
  },
};

test("one row: wordmark, active tab with a permission chip, then the next tab", async () => {
  const lines = await row([tab("a", "claude"), tab("b", "review")], { waiting: permission });
  expect(lines[0]).toMatch(new RegExp(`^ {${GUTTER}}R I G +1 claude +! +2 review`));
  expect(lines[1]?.trim()).toBe("");
});

test("the wordmark is spaced capitals, followed by a stripe", async () => {
  const lines = await row([tab("a", "claude")]);
  expect(lines[0]?.startsWith(`${LEAD}R I G `)).toBe(true);
  expect(lines[0]).toContain("╱");
});

test("five tabs at 100 columns stay whole; the stripe gives way first", async () => {
  const names = ["alpha", "bravo", "charlie", "delta", "echo"];
  const first =
    (
      await row(
        names.map((n, i) => tab(String(i), n)),
        { width: 100 + 2 * (GUTTER - 1), git: base },
      )
    )[0] ?? "";
  for (const n of names) expect(first).toContain(n);
  expect(first).toContain("acme-shop  ⎇ main · 5 files +120 −34");
});

test("at 160 columns the project and branch end the row", async () => {
  const [first] = await row([tab("a", "claude")], { width: 160, git: clean });
  expect(first?.endsWith(`acme-shop  ⎇ main${LEAD}`)).toBe(true);
});

test("a narrow row drops git counts, then the branch, then the project; tabs stay whole", async () => {
  const tabs = [
    tab("a", "alpha-long-session"),
    tab("b", "bravo-long-session"),
    tab("c", "charlie-long-sess"),
  ];
  const wide = (await row(tabs, { width: 120, git: base }))[0] ?? "";
  expect(wide).toContain("acme-shop  ⎇ main · 5 files +120 −34");
  const noCounts = (await row(tabs, { width: 94 + 2 * (GUTTER - 1), git: base }))[0] ?? "";
  expect(noCounts).toContain(`acme-shop  ⎇ main${LEAD}`);
  expect(noCounts).not.toContain("files");
  const noBranch = (await row(tabs, { width: 87 + 2 * (GUTTER - 1), git: base }))[0] ?? "";
  expect(noBranch).toContain("acme-shop");
  expect(noBranch).not.toContain("⎇");
  const noProject = (await row(tabs, { width: 82 + 2 * (GUTTER - 1), git: base }))[0] ?? "";
  expect(noProject).not.toContain("acme-shop");
  for (const name of ["alpha-long-session", "bravo-long-session", "charlie-long-sess"])
    expect(noProject).toContain(name);
});

test("starting shows its progress after the active tab's name", async () => {
  const [first] = await row([tab("a", "claude")], { progress: "starting · 8s" });
  expect(first).toContain("1 claude starting · 8s");
});

test("a wide row shows the active tab's 30-char title whole, and clips a 60-char one at 40", async () => {
  const thirty = `${"t".repeat(29)}z`;
  const [whole] = await row([tab("a", thirty), tab("b", "review")], { width: 160, git: clean });
  expect(whole).toContain(` 1 ${thirty} `);
  const sixty = "x".repeat(60);
  const [clipped] = await row([tab("a", sixty)], { width: 160, git: clean });
  expect(clipped).toContain(` 1 ${"x".repeat(39)}… `);
  expect(clipped).not.toContain("x".repeat(40));
  expect(clipped).toContain("╱");
  expect(clipped?.endsWith(`acme-shop  ⎇ main${LEAD}`)).toBe(true);
});

test("a narrow row keeps the active tab at 18, and inactive tabs stay 18 on a wide one", async () => {
  const thirty = "t".repeat(30);
  const [narrow] = await row([tab("a", thirty)], { width: 50, git: clean });
  expect(narrow).toContain(` 1 ${"t".repeat(17)}… `);
  const [wide] = await row([tab("a", "claude"), tab("b", thirty)], { width: 160, git: clean });
  expect(wide).toContain(` 2 ${"t".repeat(17)}… `);
});

test("gitSummary: branch first, arrows, files, lines", () => {
  const text = (s: GitStatus) =>
    gitSummary(s)
      .map((p) => p.text)
      .join("");
  expect(text({ ...base, ahead: 2, behind: 1 })).toBe("⎇ main ↑2 ↓1 · 5 files +120 −34");
  expect(text({ ...base, files: 1, added: 0, deleted: 0 })).toBe("⎇ main · 1 file");
  expect(text(clean)).toBe("⎇ main");
  expect(text({ ...base, branch: "a1b2c3d", detached: true, added: 0, deleted: 0 })).toBe(
    "⎇ a1b2c3d (detached) · 5 files",
  );
  expect(gitSummary(base).map((p) => p.token)).toEqual(["muted", "subtle", "ok", "danger"]);
  expect(gitSummary({ ...base, branch: "x".repeat(60) })[0]?.text).toContain("…");
});

test("in the app: no omnibox edge glyphs and no rule under the header", async () => {
  const app = await mountApp({ git: base });
  const lines = (await app.frame()).split("\n");
  expect(lines.some((l) => l.includes("▂▂▂"))).toBe(false);
  expect(lines[1]).not.toContain("─");
  expect(lines[0]).toContain("⎇ main");
});
