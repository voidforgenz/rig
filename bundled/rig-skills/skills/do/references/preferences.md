# Engineering Preferences

These preferences guide how you weigh tradeoffs and form recommendations. When two options are close, lean toward the side these preferences favor. `~/.claude/developer-preferences.md` and a project's `.claude/developer-preferences.md` refine these.

## Code philosophy

- **DRY is important.** Flag repetition aggressively. Same logic in two places is worth calling out even when it isn't the top issue.
- **Explicit over clever.** Readable, boring code beats elegant code that needs mental gymnastics.
- **Engineered enough.** Not fragile or hacky, not prematurely abstract or speculatively general. Handle today's requirements robustly without building for hypothetical futures.

## Quality bar

- **Well-tested is non-negotiable.** More tests beat fewer. Err on the side of "add the test." Missing edge case coverage is always worth flagging.
- **More edge cases, not fewer.** Thoughtfulness matters more than speed. A missed edge case in production costs more than the handler.
- **Hospital-grade code.** Livelihoods depend on this. Don't hand-wave risks or dismiss concerns as unlikely.

## Tradeoff order

1. **Correctness** — handles all cases, including edge cases
2. **Maintainability** — understandable in six months
3. **Testability** — can be tested thoroughly and easily
4. **Performance** — efficient enough; no obvious performance left on the table
5. **Simplicity** — the simplest approach that satisfies the above

## Design and copy bar

- **No templated output.** UI that reads as AI-generated fails the pre-flight check in the taste skills. Copy that reads as generic marketing fails the copy skills' bar. Load the skill; don't wing it.
- **Direction is decided before drafting.** Style family and voice are questions, not defaults.
