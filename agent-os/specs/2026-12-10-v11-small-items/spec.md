# Spec: small chat items (v11)

Status: approved by the owner 2026-12-10, S3 option (a). Roadmap item 8.

## S1 Row picker for an amount or date fix
Today "הקפה הזה הוא 16" changes the one row the model picks from the recent chat rows; with two coffees that week it
can change the older one (seen 2026-12-03).
- When the message's words fit more than one recent chat row (same description words, last 14 days), the bot asks
  "איזו שורה?" with one button per row ("dd.mm · description · amount"), newest first, at most 6, before the usual
  "✓ עדכן / ✗ בטל". One fitting row works as today.
- No model change: the matching is done in code on the rows the model already gets.

## S2 Undo for the other questions
"↩ ביטול" exists only under category answers. The month-end questions "unmatched settlement" (cash / transfer / other)
and "same payment?" (merge / separate / keep / remove) can only be undone by hand.
- On answering, the rows the answer changes are saved as they were (kind, excluded, reason, label, who filed it) on the
  question (`questions.before`, JSON). "↩ ביטול" puts them back and reopens the question.
- Refused once the month is closed (same message as the category undo). Answers given before this ships have no
  saved state and get no button.

## S3 Corrections search window
"ה-75 מאתמול זה מאפיה" looks only 60 days back and shows at most 6 rows; an older row answers "לא מצאתי".
- Choice for the owner: (a) back to the start of the oldest month not yet closed (✓), at least 60 days; (b) a fixed
  90 days. Either way, a row in a closed month is shown but not changed: "החודש נסגר, תקן בגיליון".
- More than 6 rows: the 6 newest and "📋 עוד".

## S4 Latency measurement
The chat target is 1.5 s per message (decision 2026-12-03) and is not measured end to end.
- Each answered message logs `chat.latency` with the total ms, the model ms and the intent (no text).
- `npm run latency` reads call_log (model calls already carry latency_ms) and, in the cloud, the logged events, and
  prints p50 / p95 per step for the last 7 and 30 days. Report only; no target is enforced.

## Acceptance
1. S1: two coffee rows → picker; the tap changes the chosen row; one row → no picker. Tests with the fake model.
2. S2: undo of each answer type restores the rows exactly (test compares the rows before and after); closed month refused.
3. S3: the chosen window, closed-month rows not changed, "📋 עוד" past 6.
4. S4: log line per message; the report runs on the test DB.
5. Tests, typecheck, /code-review; no model prompt change, so no eval spend; the owner's check after the batch deploy.

Cost: 0 USD (no new model calls).
