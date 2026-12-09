# Tasks: expected income, "left to plan" and savings always shown (v7d)

Code tasks are ticked when green; task 7 is done only after the owner's phone check and the Turso read-back.

- [x] 1. Start month per line (D5): new line from the last closed month, a change from the current month (2026-12-09: `hasBudgetFor` in src/db/budgets.ts; the draft asks per block or label, the proposal keeps the last closed month; 308 tests)
- [x] 2. "Left to plan" calculation and wording (D2), unit-tested on synthetic budgets (2026-12-09: `planOf` / `leftLine` / `planSum` in src/insights/plan.ts, not shown in any reply yet (task 5); 312 tests)
- [x] 3. Expected income: budget_set for income in the prompt and the draft, proposal line, headline income line (D1, D6) (2026-12-09: income block budget in compare.ts, "צפוי" badge 🟢/🔴, "הכנסה צפויה" draft and proposal line, an income label refused, prompt and help lines; eval cases in task 6; 314 tests)
- [x] 4. Savings always in the proposal and the headline (D3) (2026-12-09: the proposal keeps "יעד חיסכון: בלי יעד" with ✏️ (saved only if set above 0); the headline shows "חסכונות: 0 ₪ 🟠"; 315 tests)
- [x] 5. "נשאר לחלוקה" in the draft, after ✓, under the proposal and in the headline; the "תקציבים" command (D2, D4) (2026-12-09: the draft says "אחרי השמירה: …" with its own line replaced; the headline ends with it when the month has budgets; "תקציבים" is matched before the model, help line added; 318 tests)
- [ ] 6. Invented chat eval cases, `eval:chat -- run --repeat 3`, /code-review
- [ ] 7. Notes, push, redeploy, owner's phone check, Turso read-back
