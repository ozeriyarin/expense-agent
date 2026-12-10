# CLAUDE.md

## What this is

expense-agent: a personal household expense assistant. CSV exports (Cal, Isracard, Bank Hapoalim) and a chat line go
in; categorized rows land in SQLite (libSQL), get exported monthly into Yarin's Excel template, and weekly/monthly
summaries go to Telegram. TypeScript, Anthropic SDK + Gemini client directly, no agent framework. Owner: Yarin Ozeri.
Public repo `ozeriyarin/expense-agent`, solo, commit straight to `main`.

**Project note (source of truth for status, decisions, lessons):** `C:\second-brain\01 Projects\expense-agent\expense-agent.md`.
Read it first in every session, update Status / Next / Decisions as they change, and mirror new decisions into
`docs/decisions.md`.

## Rules for Claude here

- Open every reply with "ירין," and answer in English unless told to use Hebrew.
- Yarin is involved in every decision: explain in a few lines, recommend with the reason, ask, then act. Keep working
  on what does not depend on the open question. Say the cost when a choice affects the API budget.
- Zero financial data in the repo. Real exports, the seed merchant map, the eval set, the DB and traces live in
  `EXPENSE_DATA_DIR` (default `C:\expense-data`). Synthetic fixtures only under `tests/fixtures/`. Never copy, print
  or quote rows from real files into code, tests, docs or commit messages, and never reuse a real value (amount,
  card digits, salary, rent, name) as a test or example value: invent one. The guard also checks a private
  denylist in `EXPENSE_DATA_DIR/guard-denylist.txt`; add new real values there when they come up. A plain config
  number can equal a denylisted value; move it into a git-ignored settings file (as `RUN_MEMORY` in `.env.deploy`).
- Secrets only via `.env` (git-ignored). `scripts/guard-staged.mjs` runs before every commit (git hook and Claude Code
  hook); if it blocks, fix the cause, never bypass it.
- Every model call goes through `src/core` (hooks, budget, fallback ladder, tracing). No vendor SDK import outside
  `src/providers/`.
- The LLM never computes a number; every figure in reports and answers comes from a typed query over the DB.
- Tests run offline. Every provider has a fake. Never hit the network in tests.
- Comments: one line, only when intent is not obvious. Design rationale lives in `agent-os/` and `docs/`
  (`docs/design-notes.md` per module, CLI usage in `docs/cli.md`). This and the vendor-import rule are checked by
  `scripts/code-rules.mjs` in the pre-commit hook (spec v12).
- Commit messages: `<type>: <what it does>`; tests green first.

## Workflow (Agent OS)

- `agent-os/product/` (mission, roadmap, tech-stack) and `agent-os/standards/` set the frame.
- One spec per milestone in `agent-os/specs/<date>-<slug>/`: `spec.md` (goal, scope, numbered acceptance criteria,
  design), `plan.md`, `tasks.md`. Build order and decisions come from the project note; do not re-decide them.
- Order: spec -> code + tests -> `npm run typecheck` -> `npm test` -> eval report if prompts/models changed -> notes -> commit -> `/code-review` on the diff before push (solo repo, no reviewer agent).
- Two evals, rules in `agent-os/standards/evals.md`: `npm run eval` (categorize) and `npm run eval:chat` (the whole chat flow, five categories, `--repeat`, `--down anthropic`, reports in `evals/results/`). A new or changed chat intent, chat/guard prompt or ladder adds invented cases to `src/eval/chat-cases.ts` and runs `eval:chat -- run --repeat 3` before the push (lesson 2026-12-08).
- A phone check whose step writes data (a ✓ save, an approve) is confirmed by reading the write back (Turso row count or the log event) before its task is ticked, and a claim about real data is checked before it is said (lesson 2026-12-08).

## Commands

```bash
npm install
npm run hooks:install        # once per clone: git pre-commit guard + tests
npm run typecheck
npm test
npm run guard -- --all       # scan the whole tree for data/secrets
npm run import -- <file>     # import one export (Cal / Isracard / Hapoalim), idempotent
npm run questions            # answer pending "ask when unsure" rows
```

## Layout

`src/core` (hooks, budget, ladders, walker, tracing) | `src/providers` (anthropic, gemini, fake) | `src/parsers` |
`src/dedup` | `src/db` | `src/categorize` | `src/chat` (Telegram chat, rules and budget menus, ledger) |
`src/insights` (budget comparisons and their fixed Hebrew texts) | `src/month` | `src/export` | `src/gate` |
`src/store` | `src/cloud` | `src/server` | `src/telegram` | `src/eval` | `src/cli`. Tests mirror this under `tests/`,
all offline.

## Environment

`.env` keys: `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `VOYAGE_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`,
`EXPENSE_DATA_DIR` (default `C:\expense-data`), `BUDGET_HARD_USD=3`, `BUDGET_SOFT_USD=2`, `DATABASE_URL` (file or Turso).

## Gotchas

- `git commit` runs the guard plus the full vitest suite twice (git hook and Claude Code hook); expect about a minute.
- Hookify rules in `.claude/hookify.*.local.md` must stay pure ASCII (Windows cp1255 parse breaks on emoji).
- learning-output-style is on in this repo: expect to be asked to write the decision-shaping code yourself.
