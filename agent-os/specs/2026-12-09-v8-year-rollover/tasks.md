# Tasks: the 2027 workbook and the year rollover (v8)

Code tasks are ticked when green; task 6, the last, is done only after the owner's check of the real 2027 file.

- [x] 1. `bookFor(workbook, month)` and its use in run, review copy, backup, ✓ and the eval CLI (Y1, Y7) (2026-12-09: `bookFor` in src/store/workbooks.ts; a run whose year file is missing stops at the new stage "book" before planning, nothing written; 324 tests)
- [x] 2. Workbook cache reads `BOOKS` plus the derived current and previous year files, skips missing ones, loads a new year file after its ✓ (Y6) (2026-12-09: `yearBooks` option: this and last year's files by the workbook's name, missing files skipped with workbooks.missing, refresh picks up a new file; cloud and PC bot wired; 325 tests)
- [x] 3. Create the next year's file from the previous one: amounts emptied, December's row names in every month, other sheets as they are; unit tests on a synthetic book (Y2, Y3, Y4) (2026-12-09: `newYearBook` in src/export/new-year.ts, a "number" cell edit; checked on an in-memory copy of the real 2026 file: 12 months with 0 amounts and December's 180 row cells, 19 sheets, המאזן שלי and ראשי unchanged, סיכום שנתי formulas kept; 327 tests)
- [x] 4. 📗 offer after December's ✓ and when a run finds no year file; review copy as a file, ✓ saves, never overwrites (Y2, Y5) (2026-12-09: `actions.year` make/ok/no and the `Y:` tap; offer after December's ✓ and on stage "book"; in the cloud the tap is answered inline (one read, one write), not queued; 329 tests)
- [ ] 5. Help and prompt examples name the current year (Y7); tests, typecheck, /code-review
- [ ] 6. Notes, push, deploy (with the batch), owner creates 2027 from the bot and opens it in Excel
