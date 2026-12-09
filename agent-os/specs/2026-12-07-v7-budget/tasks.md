# Tasks: budget + insights (roadmap item 3)

Numbers follow `plan.md`. A task is done when its tests pass, typecheck is clean and the guard is green; task 8 is
done only after the owner's phone check. Code tasks are ticked when green; the real check is task 8 and the roadmap
item (owner 2026-12-08).

- [x] 1. `budgets` table, `setBudget`, `budgetsFor` (test: a change in month M leaves earlier months unchanged) (built 2026-12-08, 4 tests, 263 total; real check with task 8)
- [x] 2. Comparisons: vs budget, vs last closed month, vs 3-month average (test: every number equals the synthetic book's totals) (built 2026-12-08: `src/insights/compare.ts`, expenses vs budget, savings vs target, income lines, top 3 moves; 6 tests, 269 total; real check with task 8)
- [x] 3. Hebrew templates: full report, one line, summary after ✓ (tests on fixed inputs) (2026-12-08: `src/insights/text.ts`, savings worded as a target, income as a trend; 5 tests, 274 total)
- [x] 4. "תקציב" matched in code; intents `budget_set` / `budget_query`; pending `budget` with ✓ / ✏️ (test: saved only after ✓; the fake model records no call for "תקציב") (2026-12-08: `src/chat/budget-menu.ts`, the draft lives in `chat_state` like the rules menu instead of a pending kind, taps `T:`; "תקציב <month>" also in code; 7 tests, 281 total; chat eval not run)
- [x] 5. Starting budgets proposed from the 3-month average; ✓ all, ✏️ one, ✗ cancel (2026-12-08: shown by the bare "תקציב" while no budget was ever saved; expense blocks and savings, to tens, blocks averaging 0 left out; 283 tests)
- [x] 6. Budget line under a closed-month spending answer (2026-12-08: also the savings target line and the income trend line; only for a period inside one closed month; 284 tests)
- [x] 6a. Same month last year in every monthly comparison and the one-month line (2026-12-08)
- [x] 6b. Same period last year under answers for longer periods, closed months in both years only (2026-12-08; spending, income and savings answers)
- [x] 6c. "השוואה שנתית" / "השוואה <year>": year vs year per block, income, savings, balance, top moves (2026-12-08; also "השוואת שנים"; 5 tests on a two-year book, 289 total)
- [x] 7. Summary after ✓ on a month, once per month (test: a second approval sends nothing) (2026-12-08: `src/insights/summary.ts`, appended to the ✓ reply after the workbook reload, on the PC bot and the cloud task alike; once-marker in `chat_state`; 291 tests)
- [x] 8. Notes, service redeploy, owner's phone check (2026-12-09: saving with ✓ seen in the cloud: 9 rows at 09:09 and 4 more at 15:28-15:32 in Turso, each with a budget.set event. 2026-12-08: revision 00005 at 52f2572; seen: proposal and draft texts, savings target, answers, budget follow-up, yearly comparison. Not seen: saving a budget with ✓, no budget was saved (0 rows, no tap in the logs). Re-checked with v7c task 6)
