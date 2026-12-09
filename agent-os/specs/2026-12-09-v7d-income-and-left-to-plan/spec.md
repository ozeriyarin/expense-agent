# Spec: expected income, "left to plan" and savings always shown (v7d)

Status: approved by the owner 2026-12-09 (three choices, all as recommended), after the v7c phone check: "we need to
set the income when we set the budget and each time say נשאר 5000 ₪"; "why isn't the savings block appearing?".

## Problem
Budgets cover expenses and a savings target only, so nothing says how much of the month's income is still unplanned.
The proposal drops any line whose 3-month average is 0, and the headline hides savings at 0 with no target, so
savings vanished (no savings in July-November). There is no way to see all current budgets at once. Once any budget
exists, a new line (income, savings, a block never budgeted) starts at the current month, so the last closed month's
report never shows it.

## Decisions
- D1 **Expected income.** The income block can have a budget: the expected monthly income. Set from the chat
  ("הכנסה צפויה 26000", "תקציב הכנסות 26000") with the same ✓ / ✏️ / ✗ draft. The proposal adds an expected-income
  line from the 3-month average. Income labels keep no budget.
- D2 **Left to plan.** "נשאר לחלוקה: X ₪" = expected income − savings target − expense budgets. A block budget counts
  once; a label budget counts only when its block has no budget. Negative shows as "חסר לחלוקה: X ₪ 🔴". With no
  expected income the line says how to set it. Shown: in every budget draft (after this save), after ✓, under the
  proposal, in the headline's 🎯 part, and in "תקציבים".
- D3 **Savings always shown.** The proposal always has a savings-target line, even at 0 ("בלי יעד", editable with ✏️).
  The headline always has the savings line, 0 ₪ included.
- D4 **"תקציבים".** Lists the budgets in force this month: expected income, the savings target, each expense budget
  (block, then its labels), each with the month it applies from, then D2. Fixed text, no model call.
- D5 **Start month per line.** A line that never had a budget starts at the last closed month (so its report shows it
  at once); a change to a line that has one starts at the current month, so approved months keep their numbers.
  Replaces the v7c R7 rule "first budgets only". ✓ still saves the month the text named.
- D6 **Income in the reports.** The headline's income line adds the expected amount: "הכנסות: 31,306 ₪ · צפוי
  26,000 ₪ 🟢 מעל ב-5,306 ₪" (below expected 🔴 "חסר X").

- D7 **Expense or budget?** A message that is only a whole block's name and an amount ("דיור 7200", "דיור 7200₪")
  gets "הוצאה או תקציב?" with two buttons instead of a guess, with no model call: 🎯 opens the budget draft, 🧾 reads
  the message as an expense as before. A store or item name ("סופר 300", "קפה 18") is not a block name and is
  unchanged. Added 2026-12-09 after "דיור 7200₪" was read as an expense during the phone check (owner's yes).

## Acceptance
1. A synthetic budget set (income, savings, blocks, a label inside a budgeted block, a label alone) gives the exact
   "נשאר לחלוקה" value, negative case included.
2. The proposal from months with 0 savings has a savings line; the headline of a month with 0 savings shows it.
3. "תקציבים" matches a fixed expected text.
4. With budgets from 2026-11, a new income budget on 2026-12-09 starts at 2026-11; a change to an existing block on
   that date starts at 2026-12.
5. Chat eval `--repeat 3` passes with new invented cases for "הכנסה צפויה", "תקציב הכנסות" and "תקציבים".
6. The owner's phone check: set expected income and a savings target, see "נשאר לחלוקה" in the draft, after ✓, in
   "תקציבים" and in the November headline; then the rows read back from Turso.

## Cost
0 USD at run time (fixed templates). The chat prompt gains the income-budget wording, so one chat eval run,
about 0.03 USD.
