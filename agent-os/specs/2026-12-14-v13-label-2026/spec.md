# Spec: label all of 2026 (v13)

Status: draft, waiting for the owner's approval. Roadmap item 10, before item 4 (the dashboard), owner's order
2026-12-14. Owner's choice 2026-12-14: rows take the label of the sheet cell they match; the model only for what is
left; the sheet is never written.

## Why
The months the owner filled by hand (January to April, October, November 2026) have no labels in the DB: January to
March have no rows at all, April, October and November are stored but unlabelled. פירוט, the dashboard (item 4) and
the model's examples need labelled rows for every month of the year.

## L1 Labels from the sheet
For one month, `matchTruth` (src/eval/truth.ts, the eval's reader) matches each formula component of the month's sheet
to one row of that month, only when the match is unambiguous. Each matched row gets the cell's block and label,
`confidence = 1`, `categorized_by = 'sheet'`. Matched rows join the eval set for that month (replacing what is there,
as an approved month does today).

## L2 The model only for the rest
Rows L1 leaves unlabelled (a cell the owner typed as one sum, an ambiguous amount, a row the owner left out) go through
the steps a month run already has, in the same order: chat merge, past-months lookup, merchant rules, the model, and
questions to Telegram. The run stops there: no slot plan, no review copy, no sheet write.

## L3 Check against the sheet
After labelling, for every sheet line: the sum of the DB rows labelled to it vs the cell's value. Lines that differ,
and rows labelled to a line the sheet does not have, are listed in the run's output. Nothing is changed; the owner
decides per difference (usually: a leftover the model filed elsewhere).

## L4 The month counts as closed
When no question is open and L3 lists no difference, the month is marked closed; with differences it closes only on
`--close`, after the owner has gone through them (added in task 2, so a difference is never closed unseen). Closed means `month_runs` stage `done`, summary "labelled from the sheet".
So the monthly run never rewrites it, and chat corrections show its rows as 🔒 (the sheet stays the truth for it).

## L5 How it runs
`npm run label -- <YYYY-MM>` on the PC, against the cloud DB (the same `DATABASE_URL` the bot uses), reading the
workbook from the same store as the month run. `--estimate` first: rows matched, rows left, model calls and cost, no
call made. Running it again continues where it stopped, like the month run. No deploy needed.

## L6 January to March
The owner downloads the exports (statements billed February to April, bank movements January to March) into the
exports folder; `npm run import` stores them, then L1 to L4 as for any month.
Amended 2026-12-14 (owner: "build the pdf for those"): the card statements came as 14 Isracard PDFs (billed January
to April 2026), so `npm run import` also reads that PDF layout (src/parsers/isracard-pdf.ts, `unpdf` for the text
positions). Every statement's rows must add up to its printed totals, or the import reports it. The labels still come
from the sheet; the PDF only supplies the rows.

## Cost
Estimate first, per month. Expected about 0.3 USD for the six months together (the model sees only the leftovers).
This month's spend is about 1.11 USD of the 2 USD soft cap.

## Acceptance
1. Unit tests on synthetic rows: matched rows get the sheet label; leftovers go to the categorizer; the L3 report
   lists a planted difference; the sheet is never written (the store's write is not called).
2. April, October and November labelled: every row has a label or an open question; the L3 report reviewed with the
   owner.
3. January to March labelled after the owner's files.
4. Owner's check: "פירוט" on a label for April shows charge names instead of 📄 sheet amounts.
