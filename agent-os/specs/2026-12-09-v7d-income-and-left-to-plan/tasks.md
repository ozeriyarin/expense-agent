# Tasks: expected income, "left to plan" and savings always shown (v7d)

Code tasks are ticked when green; task 8, the last, is done only after the owner's phone check and the Turso read-back.

- [x] 1. Start month per line (D5): new line from the last closed month, a change from the current month (2026-12-09: `hasBudgetFor` in src/db/budgets.ts; the draft asks per block or label, the proposal keeps the last closed month; 308 tests)
- [x] 2. "Left to plan" calculation and wording (D2), unit-tested on synthetic budgets (2026-12-09: `planOf` / `leftLine` / `planSum` in src/insights/plan.ts, not shown in any reply yet (task 5); 312 tests)
- [x] 3. Expected income: budget_set for income in the prompt and the draft, proposal line, headline income line (D1, D6) (2026-12-09: income block budget in compare.ts, "צפוי" badge 🟢/🔴, "הכנסה צפויה" draft and proposal line, an income label refused, prompt and help lines; eval cases in task 6; 314 tests)
- [x] 4. Savings always in the proposal and the headline (D3) (2026-12-09: the proposal keeps "יעד חיסכון: בלי יעד" with ✏️ (saved only if set above 0); the headline shows "חסכונות: 0 ₪ 🟠"; 315 tests)
- [x] 5. "נשאר לחלוקה" in the draft, after ✓, under the proposal and in the headline; the "תקציבים" command (D2, D4) (2026-12-09: the draft says "אחרי השמירה: …" with its own line replaced; the headline ends with it when the month has budgets; "תקציבים" is matched before the model, help line added; 318 tests)
- [x] 6. Invented chat eval cases, `eval:chat -- run --repeat 3`, /code-review (2026-12-09: 5 new cases, 39/39 x3, 0.0197 USD; review found 5 nits, all fixed in 37bfded: summary after ✓ gets the left line, income shows expected and average, "תקציבים" lists unknown blocks and takes "התקציבים?", one-line comments; 320 tests)
- [x] 7. "הוצאה או תקציב?" for a bare block name and an amount (D7) (2026-12-09: matched before the model; each question has its own id in the buttons and is taken once (`takeState`); income asks "הכנסה או הכנסה צפויה?"; ₪, ש"ח and שקל read; no prompt change, so no eval run; /code-review: 1 important, 5 nits, all fixed)
- [ ] 8. Notes, push, redeploy, owner's phone check, Turso read-back, including D7 (2026-12-09: revision 00007-mgf; budget rows and budget.set events read back, see the project note; waiting for the owner's look at "תקציבים", the November headline, and D7 on the phone)
