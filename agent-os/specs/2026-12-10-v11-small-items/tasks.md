# Tasks: small chat items (v11)

Code tasks are ticked when green; task 6 is done only after the owner's check.

- [x] 1. Row picker for an amount or date fix (S1) (2026-12-10: `fittingRows` (shared word, prefix ה/ו/ב/ל/מ/ש dropped), "איזו שורה?" with f:<id>:<i>, then the usual ✓ עדכן; 345 tests)
- [x] 2. `questions.before` and ↩ ביטול for settlement and same-payment answers (S2) (2026-12-10: snapshot of the touched rows saved on answer; ↩ ביטול restores them and reopens; closed month refused; older answers get no button; 346 tests)
- [x] 3. Corrections window and 📋 עוד (S3) (2026-12-10: `correctionStart` = oldest open month, at least 60 days; up to 30 rows, 6 a page, 🔒 closed month answered "מתקנים בגיליון"; 347 tests)
- [x] 4. `chat.latency` log and `npm run latency` (S4) (2026-12-10: the per-message log already existed as chat.parsed / chat.replied (totalMs), so no new event; `npm run latency` gives p50/p95 per step from call_log, `--logs <file>` adds whole answers from saved bot logs; first run: chat Haiku p50 1094 ms, p95 1500 ms; 349 tests)
- [ ] 5. Tests, typecheck, /code-review
- [ ] 6. Notes, push and deploy with the batch, owner's check on the phone
