# Tasks: readable budget and insight replies (v7c)

Code tasks are ticked when green; task 6 is done only after the owner's phone check.

- [x] 1. Number style helpers: whole ₪, month names and ranges, 🔺/🔻 with 🔴/🟢 by kind, 🟠 for savings (R4) (2026-12-08: `src/insights/style.ts`, 4 tests; not used by any reply yet, tasks 2-4 switch them over)
- [x] 2. Headline report and the 📋 details tap (R1, R2, R3) (2026-12-08: `headlineReport` / `detailsReport` in `src/insights/text.ts` replace `fullReport`; 📋 = tap `T:d:<month>`; income marked 💰 in the details; 304 tests)
- [x] 3. Answers: spending, income, savings, balance in the new style (R5) (2026-12-08: "<what> · <period in words>: <whole ₪>", months listed in calendar order, the line under an answer leads with the average; 304 tests)
- [ ] 4. Summary after ✓ and the yearly comparison in the headline style (R6)
- [ ] 5. Budgets apply from the last closed month (R7)
- [ ] 6. Chat eval `--repeat 3`, notes, push, redeploy, owner's phone check
