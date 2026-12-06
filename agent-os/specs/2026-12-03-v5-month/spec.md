# Spec: monthly flow (milestone 5)

Status: building 2026-12-03. No real values in this file.

## Goal
One command closes a month: `npm run month <YYYY-MM>`. It runs every step that needs no owner, stops when it needs
him, and continues from where it stopped when run again. The owner answers and approves in Telegram.

Decided by the owner on 2026-12-03: resumable stages; questions and the approval in Telegram; every export folder is
read (exports follow the billing date, so a month's purchases sit in files of two billing months).

## Stages (stored per month in `month_runs`)
1. **import**: every `.xlsx` under `EXPENSE_DATA_DIR/exports` (files starting with `_` are skipped). Re-imports are
   skipped by file hash; the same statement line in two files counts once (dedup, decision 2026-12-03).
2. **match chat rows** (decision 2026-12-03, "exact = merge, near = ask"): each counted chat row of the month is checked
   against bank and card rows of the same sign within 5 days (a Bit/PayBox chat row only against Bit/PayBox file rows).
   Exactly one row with the same amount merges by itself: the file row stays (its date and wording) and takes the chat
   label unless the owner labelled it; the chat row is excluded as `merged_with:<id>`. More than one exact row, or a near
   amount (up to 20 ₪ or 25% apart), becomes a `chat_match` question "אותה עסקה?" (yes per candidate, or "two payments").
   No file row at all becomes a question: keep it (paid by the partner or from an account we do not import) or remove it
   (`removed_at_month_end`). Answered rows are never asked again. Cash chat rows are stored as `cash_info_only` and
   never counted: the ATM withdrawal in the bank file is the expense.
3. **categorize** the month's rows with no category: first the filled months (the exact merchant name with one label
   there, or the same merchant and amount; an open question on such a row closes as answered by history), then rules,
   then the categorize ladder. A rule with an empty category excludes the row as `ignored_by_rule`. Cost cap per run:
   `--max-usd` (default 0.5).
4. **questions**: if any month row has an open question, the bot sends them and the run stops. Category questions go
   one per merchant (same name, same direction): one answer files all its rows and saves a merchant rule. Bit,
   transfers, cheques and cash withdrawals stay one per row and make no rule. "אחר" opens the block and label menus,
   so every answer ends in a label.
5. **slots** (decision 2026-12-06): each label takes its own row, the row the previous month used for it, or an empty
   "רשמו ... בלחיצה" slot. When a block has none left, no label is replaced: the run stops and asks in Telegram
   (`month_slots`, buttons `S:<id>:<i>`): "במקום: <a row with no money this month>" or "לצרף לשונות". Run again after.
   The approval message counts empty-slot fills and lists every replaced label.
6. **gate**: the completeness gate on the month's rows and the export files that hold them. A failed check stops the
   run; `npm run month -- explain <YYYY-MM> <check-id>` accepts a legitimate difference (never the questions check).
7. **review copy**: the month's lines (one formula component per row, refunds negative) are placed by `planMonth`
   into a copy of the workbook next to the original: `<name> - <month> לבדיקה.xlsx`. The original is untouched.
8. **approval**: the bot sends a summary (income, savings, expenses, balance, renamed and new rows, new merchants)
   with ✓ אשר והחלף / ✗ לא עכשיו. ✓ backs up the original to `EXPENSE_DATA_DIR/backups` and replaces it with the
   copy; the bot reloads the workbook months it answers from. The month's file rows with their final labels join
   `EXPENSE_DATA_DIR/eval` (latest 12 months, older archived), so the next month's past-months lookup, the model's
   examples and the eval all include it. Chat rows are left out.

## Month rule
A row belongs to the month of its date; an installment of an earlier purchase belongs to the month before its
billing date (the statement that charges it closes that month), as in the November run.

## Not in this milestone
Telegram reminder on the 1st (milestone 6), OneDrive writing (milestone 8).
