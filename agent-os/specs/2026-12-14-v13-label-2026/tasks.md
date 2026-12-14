# Tasks: label all of 2026 (v13)

- [x] 1. Sheet labels and the check (L1, L3), DB only, unit tests on synthetic rows (2026-12-14: src/month/label.ts, matchTruth returns the matched rows; tests/month/label.test.ts)
- [x] 2. `npm run label` with `--estimate`: leftovers through the month steps up to questions, month closed when none open (L2, L4, L5) (2026-12-14: src/cli/label.ts, labelMonth/estimateLabel in src/month/label.ts, month steps 2-4 shared as fileMonth; closes on its own only with no difference, else --close; docs/cli.md; 356 tests)
- [ ] 3. Run April, October, November (estimate first); go through the L3 report with the owner
- [ ] 4. January to March after the owner's exports (L6)
- [ ] 5. Typecheck, tests, /code-review, notes; push with the owner's yes; owner's פירוט check on April
