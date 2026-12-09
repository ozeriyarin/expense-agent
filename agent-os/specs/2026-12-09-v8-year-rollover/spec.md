# Spec: the 2027 workbook and the year rollover (v8)

Status: approved by the owner 2026-12-09 ("Go"). The four choices below (Y2, Y3, Y4, Y5) are the owner's
answers of 2026-12-09, all as recommended. Roadmap item 6; deadline: January 2027 runs on 2027-02-01.

## Problem
The owner keeps one Excel file per year. The bot writes to one workbook named in the env (`WORKBOOK` in the cloud,
`WORKBOOK_PATH` on the PC); the year exists only in that file name (`yearOf`), and a month maps to a sheet by its
Hebrew name alone. So January 2027 would be planned against the 2026 file's "ינואר" sheet, which holds January 2026,
and fails with "row N already has a value" (`month-sheet.ts:121`); nothing is written. No code creates a workbook.
The review copy's name has no year (`reviewKeyOf`). A `BOOKS` entry whose file does not exist crashes cloud startup.
December 2026, closed on or after 2027-01-01, works as it is.

Each year's file stands alone: "סיכום שנתי" adds up its own 12 sheets and its running totals start at January;
"המאזן שלי" is typed by hand; no formula points to another file or year.

## Decisions
- Y1 **Book by the month's year.** The workbook for a month is the env workbook name with its year replaced by the
  month's year ("הוצאות והכנסות 2026.xlsx" → "הוצאות והכנסות 2027.xlsx", same folder). Run, review copy, backup and
  ✓ all use it, so December 2026 goes to the 2026 file and January 2027 to the 2027 file whatever the date. The env
  keeps naming one file (no deploy change).
- Y2 **The bot creates the new year's file** (owner's choice). It copies the previous year's file and empties the 12
  month sheets' amounts: every value cell of the block grids (formulas and numbers) and the hand-typed cells outside
  them that hold month data. Formulas that compute totals stay. Other sheets are copied as they are. It goes out as a
  review copy ("הוצאות והכנסות 2027 לבדיקה.xlsx", sent as a file like a month's copy) and ✓ saves it next to the
  2026 file. It never overwrites an existing year file.
- Y3 **Row names from December** (owner's choice). Every 2027 month sheet starts with December 2026's row names in
  the same slots, amounts empty; empty slots stay free for new rows.
- Y4 **"המאזן שלי" copied as it is** (owner's choice); the owner updates it by hand.
- Y5 **When** (owner's choice). Right after December's ✓ the reply offers "📗 ליצור את 2027". A run of a month whose
  year file is missing stops before planning and offers the same button, so 2027-02-01 never fails.
- Y6 **Reading both years.** The ledger and the labels read the env's `BOOKS` list plus the year files of the current
  and the previous year found by Y1's name; a listed or derived file that does not exist is skipped with a log line,
  never a crash. After ✓ on the new file it is loaded at once, so "תקציב", "השוואה שנתית" and month comparisons
  cross the year without a restart or env change.
- Y7 **Small year fixes.** The help text and prompt examples name the current year, not 2026; `npm run eval` for a
  month reads that month's year file.

## Out of scope
Budgets (`from_month` compares as text, already safe across years), the reminder and uploads (`previousMonth` already
handles January), the 2025 file (stays in `BOOKS` for labels and history).

## Acceptance
1. On a synthetic 2026 book: create 2027 → every month sheet's amounts are empty, the row names equal December's,
   "סיכום שנתי" totals are 0, "המאזן שלי" and the other sheets are unchanged; the file is written only on ✓; a second
   create is refused when 2027 exists.
2. Running 2027-01 with no 2027 file stops with the 📗 offer and writes nothing; after ✓ on the new file the same run
   plans into the 2027 "ינואר" sheet; approving December 2026 afterwards still writes the 2026 file.
3. Review copies of January 2026 and January 2027 have different names.
4. A missing file in `BOOKS` or a missing derived file does not stop startup.
5. Tests and typecheck green; /code-review; the owner's check on the phone: create 2027 from the bot (real file,
   approved by the owner) and open it in Excel. The January run itself is checked on 2027-02-01.

Cost: about 0 USD (no model call added; no eval run needed unless the prompt changes, Y7 is an example only).
