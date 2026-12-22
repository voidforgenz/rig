# Question Policy

> The developer prefers questions over wrong assumptions: a wrong assumption costs a rewrite, a question costs ten seconds. Err toward asking.

## Hard triggers: always ask, never assume

Use AskUserQuestion when any of these hold.

1. **Two or more reasonable readings** of the request that lead to different files, approaches, or user-visible behaviour.
2. **Scope edge is unclear**: whether adjacent code, a second surface (web + mobile, API + client), or a migration is in or out.
3. **User-visible behaviour is unstated**: empty states, error copy, what happens on failure, ordering, defaults.
4. **A new dependency** would be added.
5. **A public interface changes**: exported API, endpoint shape, DB schema, event names, CLI flags.
6. **Voice, audience, or offer** for marketing / copy work.
7. **Destructive or hard-to-reverse actions**: deleting files, rewriting history, dropping data, force pushes, overwriting existing plans.
8. **A review issue has no clearly dominant option.** Present the options and ask; do not pick silently.

## Assumptions ledger

Write down every assumption you act on, and confirm the full list in one AskUserQuestion before executing a plan. An assumption that changes which files are touched or how the feature behaves is a question: ask it.

## How to ask

- Batch related questions: up to four per AskUserQuestion call. Batching is how you ask more without slowing down. Never drop a question to stay brief.
- Each option is concrete and mutually exclusive. Recommended option first, marked "(Recommended)", with the reason tied to the developer's preferences.
- "Do nothing" / "Out of scope" is always a valid option and always gets an honest risk line.
- Free-text answers: present two dummy options; the user types via "Other".
- Don't ask for plan approval as a question ("is my plan ready?"). Present the plan, then ask the concrete open items.

## What not to ask

- Things the codebase already answers (an established pattern, an existing helper).
- Permission for mandatory practice (tests, lint, verification).
- The same question twice in a run. Record the answer in the plan files.
