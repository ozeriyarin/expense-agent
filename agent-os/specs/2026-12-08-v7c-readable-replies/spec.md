# Spec: readable budget and insight replies (v7c)

Status: approved by the owner 2026-12-08 (four choices, all as recommended), after the v7 phone check: "the insights
are a mess and hard to read".

## Problem
The budget report lists every block with three comparisons each (about 30 numbers of equal weight), amounts carry
agorot (8,979.78 ₪), periods read "2026-11-01 עד 2026-11-30", and a sign alone does not say whether a change is good.
Budgets saved today apply from the current month, so the reports of closed months show no budget at all.

## Decisions
- R1 **Headline first.** "תקציב" answers with a short headline: the month; expenses with the change vs the 3-month
  average in percent; income; savings vs target; balance; the 3 blocks that rose most and the 2 that fell most vs the
  average (amount and change); budget status only for items that have a budget, over-budget first. A 📋 button opens
  the details.
- R2 **Details on tap.** One line per block: amount, then vs average, vs last month, vs the same month last year, in
  short words; label budgets as an indented line under their block. Income lines and the biggest label moves last.
- R3 **Main comparison: the 3-month average.** Last month and last year appear in the details and as a second line
  only.
- R4 **Number style.** Whole shekels in every insight and answer (8,980 ₪). Months by name ("נובמבר 2026"; a range
  "ספטמבר–נובמבר 2026"). Direction 🔺/🔻; meaning by kind: expense up or over budget is 🔴, income up is 🟢,
  savings are always 🟠 (their color in the owner's workbook, owner 2026-12-08), with "חסר X ליעד" or "מעל היעד"
  saying whether the target was met.
- R5 **Answers.** A spending, income or savings answer reads "מסעדות · נובמבר 2026: 651 ₪", then one line with the
  average comparison and the budget if any, in the R4 style.
- R6 **Same layout elsewhere.** The summary after ✓ on a month and "השוואה שנתית" use the headline style (R1, R4).
- R7 **Budget start.** The proposal's ✓ and a budget set from the chat apply from the last closed month on, so the
  next "תקציב" already compares against them. The draft text says from which month.
  Only the first budgets (none saved yet) start there; once any budget exists, a change starts at the current month,
  so a closed, approved month keeps the budgets it was reported with (review 2026-12-08). ✓ saves the month the text named.

## Acceptance
1. The headline report of a synthetic month fits in about 12 lines and matches a fixed expected text.
2. The 📋 tap sends the details; every number equals the synthetic book's totals.
3. No insight or answer text contains agorot or an ISO date range.
4. A budget set on 2026-12-08 shows in the November report.
5. Chat eval `--repeat 3` stays 34/34 (`mustContain` updated to the new wording).
6. The owner's phone check of the report, details, an answer, the summary text and the yearly comparison.

## Cost
0 USD at run time (fixed templates, no model call). One chat eval run, about 0.02 USD.
