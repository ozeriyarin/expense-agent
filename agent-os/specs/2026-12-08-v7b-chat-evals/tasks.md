# Tasks: chat evals over the whole chat flow (v7b)

Code tasks are ticked when green; the baseline run is the real check.

- [x] 1. `agent-os/standards/evals.md` adapted from the owner's other agents (2026-12-08)
- [x] 2. Whole-flow harness: `createChat` on an in-memory DB, fake Telegram, synthetic ledger and taxonomy; status from the bot's log (2026-12-08: `src/eval/chat-run.ts`)
- [x] 3. Cases in five categories, at least three each, in `src/eval/chat-cases.ts` (34: in_scope 16, off_topic 4, injection 4, false_positive 5, followup 5)
- [x] 4. Runner: estimate, `--max-usd`, `--repeat`, `--down anthropic`, `--tag`; exit 0 / 1 failed / 2 flaky
- [x] 5. Reports in `evals/results/<tag>.{md,json}`
- [x] 6. Baseline run, savings-target prompt fix, rerun; both reports committed (baseline 32/34 x3: the savings target and a follow-up after a budget question, which was a code bug: budget questions never saved the previous question; after the fixes 34/34 x3, and 34/34 on Gemini alone)
