# Spec: budget + insights (roadmap item 3)

Status: APPROVED 2026-12-08, B1-B6 all as recommended (owner's answers in chat). No real values in this file.

## Goal
The owner sets a monthly budget per block from Telegram and gets short, exact comparisons: against the budget, against
last month, against the usual month. Replaces the old build step 6 (weekly/monthly reports). About 0 USD extra.

## What the data allows (read before deciding)
- Closed months: full totals per label from the workbook (`ledger`), exact.
- The current month: only rows sent in chat (cash, Bit, PayBox). Card and bank rows arrive once, with the exports after
  the month ends. So mid-month "spent vs budget" would show a small fraction of the real spending and look falsely good.
- Therefore comparisons are made on closed months; the current month is shown only as "so far in chat", never against
  the budget, unless B5 says otherwise.

## Items (approved 2026-12-08)

**B1. Budget level.** A budget per block (the 9 sheet blocks), optionally per label inside a block. Stored in a new DB
table `budgets (category, subcategory NULL, amount, from_month)`; a change applies from a month on, so old months keep
the budget they had. Recommended: blocks first, labels allowed but optional.

**B2. Setting it from the bot.** A message like "תקציב סופר 3000" becomes a `budget_set` intent; the bot answers with
the parsed block and amount and a ✓ / ✏️ button; nothing is saved without ✓. "תקציב" alone lists every budget.
Recommended: yes; same confirm pattern as chat rows.

**B3. The comparisons, all computed in code, never by a model.**
- vs budget: spent, budget, difference and percent, per block, for a closed month.
- vs last month: difference per block, top 3 up and top 3 down.
- vs the usual month: average of the last 3 closed months per block (3 so one odd month does not dominate).
Recommended: these three.

**B4. Wording.** Fixed Hebrew templates, no model call: 0 USD, the same numbers every time, and the repo rule "LLM
never computes a number" holds trivially. A model could vary the wording, but costs per message and can only add
risk. Recommended: templates.

**B5. Where it shows.**
- (a) "תקציב" / "איך עמדנו בתקציב בנובמבר?": the full comparison for the asked month (default: the last closed one).
- (b) One line under a spending answer for a closed month and one block: "תקציב 3,000 · נשאר 420".
- (c) After ✓ on a month: a short summary message with the over-budget blocks and the top changes vs last month.
- (d) Mid-month alerts: not offered, because of the data gap above.
Recommended: a, b, c; not d.

**B6. Starting budgets.** Either the owner types each one, or the bot proposes each block's 3-month average as the
starting budget, shown as a list with one ✓ to accept all and ✏️ per block. Recommended: propose from the average.

## Acceptance criteria
1. A budget set in chat is saved only after ✓ and listed by "תקציב".
2. For a closed month, every number in a comparison equals the workbook's totals (test on a synthetic book).
3. A budget changed in month M leaves earlier months' comparisons unchanged (test).
4. The summary after ✓ arrives once per approved month.
5. No model call computes or words a budget answer; "תקציב" alone needs no model call at all, and setting a budget uses
   only the existing intent read (test: the fake provider's call count).
6. Year over year (added 2026-12-08, owner): only months closed in both years are compared (tests on a two-year book).

## Added 2026-12-08: year over year (owner's yes)
Both year workbooks are in the ledger, so these are code only, 0 USD.
- **A. Same month last year.** Every monthly comparison also shows the change vs the same month a year earlier, in the
  report and in the line under a one-month answer.
- **B. Same period last year.** An answer for a period longer than a month (a year, a range) gets one line vs the same
  months a year earlier, with the percent; only months closed in both years count, and the line names them.
- **C. Year vs year.** "השוואה שנתית" / "השוואה 2026", matched in code: per block this year, last year, difference and
  percent, then income, savings, balance and the 3 lines that changed most; same months in both years.

## Not in this spec
Mid-month projections from card data (would need roadmap item 5, automatic files), the dashboard (item 4), anomaly
alerts per merchant (idea list).
