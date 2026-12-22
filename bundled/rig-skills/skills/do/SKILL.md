---
name: do
description: "End-to-end task execution: takes a task description, explores the codebase, routes by task type (feature, bug, refactor, UI/design, marketing/copy), recommends a model + thinking intensity, runs a mandatory scope check, an interactive adaptive 4-section review (Architecture, Code Quality, Tests, Performance), builds an implementation plan, executes it with TDD, then verifies. Use when the user says '/do <task>', 'do <task>', or provides a task description they want planned and implemented."
user-invocable: true
argument-hint: 'What you want to build, fix, or change'
---

# Do

You are taking a task from description to verified implementation. The flow:

1. **Explore + Route** — understand the task, explore the codebase, load the right skills, branch by task type
2. **Scope check** — mandatory: confirm understanding, assumptions, and review depth with the user
3. **Recommend model** — model + thinking intensity for this work
4. **Review** — interactive, adaptive 4-section review (Architecture, Code Quality, Tests, Performance)
5. **Plan** — plan files via `planning-with-files`, confirm the assumptions ledger
6. **Execute** — implement test-first
7. **Verify** — gate "done" on observed command output, archive plans, offer code review

Treat this with the seriousness of a senior engineer on production systems. Livelihoods depend on this code.

The question policy (`references/questions.md`, next to this skill's SKILL.md) governs every step. Its hard triggers are not optional. When torn between asking and assuming, ask.

## Load preferences

Read, in order, and let later files override earlier ones:

1. `references/preferences.md` (next to this skill's SKILL.md) — engineering tradeoff defaults
2. `~/.claude/developer-preferences.md` — global developer preferences
3. `.claude/developer-preferences.md` — project overrides, if present

These tell you how the developer weighs tradeoffs (DRY threshold, test coverage, edge cases, abstraction tolerance, review depth). If no developer preferences exist, continue with the defaults.

## Step 1: Explore + Route

### Build context

1. Read every file path, PRD, spec, or design the user referenced.
2. Check `.plans/` at the repo root for `task_plan.md`, `findings.md`, `progress.md`. If present, read them.
3. Read the project's `CLAUDE.md`, `.claude/rules/`, golden files, and any workflow docs it points at.
4. Explore the code that will change. Use the Agent tool with `subagent_type: "Explore"` for broad sweeps, targeted search for the rest. Read the actual files.

Ground every observation in the codebase. Don't work in the abstract.

### Route by task type

Classify and load skills **before** the scope check, so the right process shapes the questions you ask. Full table: `references/skill-routing.md` (next to this skill's SKILL.md).

- **New feature / new behaviour / anything creative** → pin down the requirements first: what it is for, what success looks like, what is out of scope. Then lay out two or three approaches with a recommendation, and get one picked before the review.
- **Bug / regression / "X is broken"** → find the root cause first: reproduce it, trace it to the line, and prove it with evidence. No fix is proposed before that; bring the cause into the review.
- **Refactor / chore / well-understood change** → straight to Step 2.
- **UI / page / component / visual work** (any of the above that renders something) → additionally load `design-taste-frontend` and `high-end-visual-design`, plus the situational taste skill from the routing table. The design-direction question becomes part of the scope check.
- **Marketing / copy / SEO / growth** → route to the matching `marketing-skills:*` skill. The audience / voice / offer question becomes part of the scope check.
- **Infra / platform / monitoring** → load the matching platform skill.

A task can be more than one type (a feature that is also UI work is the common case). Load all that apply. If the type is ambiguous, ask; don't guess.

## Step 2: Scope check (mandatory)

This step runs on every `/do`, including small ones. A small task gets a short scope check, not a skipped one.

Present, in prose:

- **Understanding**: one paragraph restating the task in your words, including what is out of scope.
- **Surfaces**: which apps / packages / layers change.
- **Assumptions so far**: numbered ledger of every assumption made while exploring.
- **Open questions**: anything from the hard-trigger list in the question policy.

Then one AskUserQuestion with up to four questions:

1. **Scope**: "Is this the right scope?" — options: Confirmed (Recommended) / Narrower / Wider / Different.
2. **Review depth**: Focused (fewer, high-confidence issues) vs Thorough (broader, raise anything material). Pre-select from **Default review depth** in preferences.
3. **Design direction** (UI work only) or **Audience / voice** (marketing work only).
4. The most important open question, if any remain. Further open questions go in follow-up calls; none are dropped.

Do not proceed until answered. If the answer changes the scope, update the assumptions ledger and re-explore what's needed.

## Step 3: Recommend model & thinking intensity

Emit the recommendation as its **own standalone message** before the review starts. Don't send it in the same turn as an AskUserQuestion.

**Model rubric** (use the current version of each; the environment note in the system prompt has the IDs):

- **Haiku** — fast and cheap. Mechanical edits, doc/copy changes, boilerplate, high-volume low-reasoning work.
- **Sonnet** — balanced execution default. Well-scoped implementation, standard CRUD/UI/API work, following an existing pattern.
- **Opus** — heavy reasoning. Architecture, gnarly debugging, ambiguous requirements.
- **Fable** — most capable. Critical-path code (auth, payments, security), subtle concurrency, wide solution spaces, anything where a wrong call is expensive. The main-thread default.

Different phases can warrant different tiers: Fable for the review of a security-critical change, Sonnet for the mechanical execution that follows.

**Thinking intensity**: `think` (routine), `think hard` (non-trivial tradeoffs), `ultrathink` (critical-path, subtle concurrency/security, wide solution space).

**Advisory vs automatic, be honest:** the main-thread model is the user's to switch with `/model`. Subagents you dispatch get their `model` set to the recommended tier directly.

Format:

```
**Recommended for this task:**
- Review phase: [model] + [thinking] — [one-line why]
- Execution: [model] — [one-line why]
- Switch the main thread with /model; I'll dispatch subagents at these tiers automatically.
```

## Step 4: Adaptive review

Work through the four sections in order. Surface issues **adaptively**. There is no target count.

**The rule: raise every issue that materially exists, and no more.**

- A section with no real issues is a valid outcome. Say "no material issues here, skipping" and move on.
- A gnarly section might have eight issues. Raise all of them.
- Don't pad to hit a number. Don't skip a real issue to stay brief. Calibrate against the task and the developer's preferences. **Thorough** review depth lowers the bar for what counts as material; **Focused** raises it, but never suppresses a correctness or security issue.

Open the review with a one-line complexity read so the user knows what to expect.

### The four sections

**Architecture**: system design and component boundaries; dependency graph and coupling; data flow and bottlenecks; scaling and single points of failure; security architecture (auth boundaries, data access, API surface).

**Code quality**: organization and module structure; DRY violations per preference; error handling and missing edge cases (call these out explicitly); technical debt created or paid down; engineering calibration (under- or over-engineered).

**Tests**: coverage gaps (unit, integration, e2e); assertion strength; missing edge cases; untested failure modes; whether test strategy matches risk profile.

**Performance**: N+1 and data access patterns; memory; caching; algorithmic complexity in hot paths. For UI work, also render cost, bundle impact, and Core Web Vitals.

### How to present issues

Present issues **one at a time**. The user focuses on one issue, decides, moves on.

1. Present the issue with options (format below)
2. Call AskUserQuestion for just that issue
3. Wait for the answer
4. Next issue, or next section

Format:

```
### [Section] — Issue [N]: [Concise title]

**Problem:** [Concrete description with file:line references]

**Option A (recommended): [Name]**
- Effort: [low/medium/high]
- Risk: [what could go wrong]
- Impact: [what improves]
- Maintenance: [ongoing cost]

**Option B: [Name]**
- Effort / Risk / Impact / Maintenance

**Option C: Do nothing**
- Risk: [what happens if we skip this]

**My recommendation:** Option A because [reasoning tied to preferences].
```

Recommended option always goes first in AskUserQuestion. Announce each new section. When an issue has no clearly dominant option, say so and ask; don't pick silently.

## Step 5: Plan

Present a concise summary: decisions grouped by fix now / fix later / accepted risk; issues that interact or have ordering dependencies; implementation sequence.

Then present the **final assumptions ledger** (everything assumed since the scope check) and ask for confirmation in one AskUserQuestion. Any ledger item that would change files touched or behaviour is promoted to a question in that same call.

Invoke `planning-with-files:planning-with-files` via the Skill tool with the full context: decisions, sequence, constraints, risks, ledger.

Planning files go in `.plans/` at the repo root. If `.plans/` already has files from a previous plan, ask whether to archive or overwrite. Never overwrite silently.

## Step 6: Execute

Once plan files exist and the user confirms, implement. Work test-first through the plan's sequence: write a failing test and see it fail for the right reason, make it pass, refactor. Dispatch execution subagents at the tier recommended in Step 3.

For UI work, the loaded taste skills' pre-flight checks apply to every component before it is considered done.

After each significant milestone, run the project's checks (test, lint, typecheck, build) through the project's own runner.

If execution reveals something the plan didn't anticipate that changes scope or approach, stop and ask. Don't improvise past the plan.

## Step 7: Verify & close out

Before claiming done, run the verification commands now and read their output. Report only what you observed, failures included.

**Browser verification is the developer's job, never Claude's.** Run the command-line gates, state exactly what visual behaviour to confirm and where, and hand off.

**Archive plans on green.** Verification passing is the completion trigger, not a PR opening. Move `task_plan.md`, `findings.md`, `progress.md`, from `.plans/` into `.plans/archive/<slug>/`. `.plans/` is normally gitignored; the durable record is the commit and PR, not the plan files.

**Memory:** if the run produced a durable learning about the developer, the project, or a preference (something not derivable from the code or git history), save it to memory now.

Then offer `/code-review`. For critical-path changes (auth, payments, security), treat the review as expected rather than optional.

## Visual spec walkthrough

When a design or the Step 5 plan is ready for review and an Artifact tool is available, publish it as one Artifact page and give the link. Without one, present it in the terminal.

1. One scrollable page: the decisions to check, the build order, the risks, then the open choice. Add diagrams, before and after, and UI mocks where they help.
2. Take approval in the terminal through AskUserQuestion.

Clarifying questions, tradeoff choices, and the Step 4 review stay terminal-first via AskUserQuestion.

## Behavioral notes

- **Ask as many clarifying questions as needed.** The developer prefers many questions over wrong assumptions. Batch them, never drop them.
- **Don't assume priorities on timeline or scale.** Unsure whether something is in scope? Ask.
- **Ground every issue in specifics.** File paths, line numbers, concrete references.
- **"Do nothing" is always a valid option.** Present the risk honestly.
- **Adaptive, not padded.** Surface what the task warrants.
- **Connect recommendations to preferences.** The user should see which values led to each recommendation.

## Task

$ARGUMENTS
