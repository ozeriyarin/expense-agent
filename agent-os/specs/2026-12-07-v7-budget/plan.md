# Plan: budget + insights (roadmap item 3)

Spec: `spec.md` in this folder, approved 2026-12-08 (B1-B6 as recommended). Everything is offline code with fakes
(0 USD); the only model call stays the existing one-per-message intent read. Each step ends green: typecheck + tests +
guard. Then a service redeploy and the owner's phone check.

## Where the numbers come from
- Spent per block and label for a closed month: the workbook ledger (`src/chat/ledger.ts`, `Ledger = Map<month, Totals>`),
  the same source the spending answers use. A month is closed when it is before the current month and the ledger has
  it. Nothing is computed from the DB's single rows.
- Budgets: a new DB table. The insight code is pure functions over (ledger, budgets, month).

## Steps
1. **Budgets table (B1).** `budgets (id, category, subcategory ('' for the whole block), amount, from_month, created_by, created_at)` in
   `src/db/schema.ts`; `src/db/budgets.ts` with `setBudget` (inserts a row; a change is a new row from a month on) and
   `budgetsFor(month)` (per category/label, the row with the latest `from_month <= month`). Amount 0 means "no budget".
2. **Comparisons (B3).** `src/insights/compare.ts`, pure: per expense block and the savings block for a month: spent, budget, difference,
   percent; vs last closed month; vs the average of the last 3 closed months (fewer when fewer exist, said in the text).
   The savings block gets a budget too (owner 2026-12-08), read as a target: putting in more than it is good, so its
   text says "חסר X ליעד" / "מעל היעד ב-X" instead of "נשאר" / "חריגה". Income has no budget but gets
   the other two comparisons (owner 2026-12-08): total and per income line vs last closed month and vs the 3-month
   average, with the lines that moved most. A label budget compares that label only.
3. **Templates (B4).** `src/insights/text.ts`, fixed Hebrew: the full report, the one line under a spending answer,
   the summary after ✓. No model, numbers formatted by the existing `money()`.
4. **Chat: "תקציב" and setting a budget (B2, B5a).** The exact word "תקציב" (and "תקציב <month>") is matched in code,
   no model call: it shows the full report for the last closed month, with the budgets in force. New intents
   `budget_set` (category, subcategory optional, amount) and `budget_query` (month) in `src/chat/prompt.ts`; a new
   pending kind `budget` with ✓ / ✏️ like chat rows; nothing is saved without ✓. A budget set now applies from the
   current month.
5. **Starting budgets (B6).** When no budget exists yet, "תקציב" proposes each expense block's and the savings block's 3-month average,
   rounded to tens, as one list: ✓ saves all, ✏️ per block asks for an amount, ✗ cancels.
6. **Line under spending answers (B5b).** A spending answer for one closed month and one block (or a label with its own
   budget) gets one line: "תקציב X · נשאר Y" or "חריגה של Y"; a savings answer for one closed month gets the target line; an income answer for one
   closed month gets "לעומת חודש קודם +X · לעומת הממוצע −Y".
7. **Summary after ✓ (B5c).** After a month is approved, one message: blocks over budget, savings under target, income vs last month and the
   average, and the 3 biggest moves vs last month. The full "תקציב" report has an income section the same way. Sent once per month (a `chat_state` key per month), after the workbook reload so the new month counts.
8. **Notes and deploy.** README/CLAUDE.md lines for the new commands, project note, service redeploy, phone check:
   "תקציב", accept the proposal, set one budget, a spending question with the line.

Added 2026-12-08 (spec "year over year"), built before step 7:
6a. **Same month last year (A).** `compare.ts` lines get `lastYear` / `vsLastYear` (month minus 12 from the ledger);
    the report and the one-line answer show "לעומת אותו חודש אשתקד".
6b. **Same period last year (B).** `samePeriodLastYear` in `compare.ts` over the closed months whose counterpart exists;
    `periodLine` in `text.ts`; added under answers for periods longer than one month.
6c. **Year vs year (C).** `compareYears` in `compare.ts`, `yearReport` in `text.ts`, command "השוואה שנתית" /
    "השוואה <year>" in `budget-menu.ts`, no model call.

## Not in this plan
Mid-month alerts (B5d, declined), card-data projections (roadmap item 5), the dashboard (item 4).
