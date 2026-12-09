# Tasks: readable budget and insight replies (v7c)

Code tasks are ticked when green; task 6 is done only after the owner's phone check.

- [x] 1. Number style helpers: whole ₪, month names and ranges, 🔺/🔻 with 🔴/🟢 by kind, 🟠 for savings (R4) (2026-12-08: `src/insights/style.ts`, 4 tests; not used by any reply yet, tasks 2-4 switch them over)
- [x] 2. Headline report and the 📋 details tap (R1, R2, R3) (2026-12-08: `headlineReport` / `detailsReport` in `src/insights/text.ts` replace `fullReport`; 📋 = tap `T:d:<month>`; income marked 💰 in the details; 304 tests)
- [x] 3. Answers: spending, income, savings, balance in the new style (R5) (2026-12-08: "<what> · <period in words>: <whole ₪>", months listed in calendar order, the line under an answer leads with the average; 304 tests)
- [x] 4. Summary after ✓ and the yearly comparison in the headline style (R6) (2026-12-08: the summary is the headline titled "סיכום" plus a pointer to "תקציב <month>" (the ✓ reply has no buttons); the yearly headline has a 📋 tap `T:y:<year>` with every block; old wording helpers removed; 305 tests)
- [x] 5. Budgets apply from the last closed month (R7) (2026-12-08: proposal ✓ and a chat budget start at the last closed month in the workbook, the current month only when none is closed; draft and proposal texts name it; 305 tests. Budgets Yarin saved before this start at 2026-12, see task 6. Review fix: only the first budgets go back to the last closed month, later changes start at the current month; ✓ saves the month the text named; 307 tests)
- [x] 6. Chat eval `--repeat 3`, notes, push, redeploy, owner's phone check (2026-12-08: 34/34 x3, revision 00006-k9h; 2026-12-09: the owner saved real budgets on the phone, rows start at the last closed month as R7 says, read back from Turso; closed by the owner)
