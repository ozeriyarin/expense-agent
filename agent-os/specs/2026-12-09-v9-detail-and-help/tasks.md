# Tasks: "פירוט" charges list and a full help (v9)

Code tasks are ticked when green; task 6, the last, is done only after the owner's phone check.

- [x] 1. Charges of a label or block in a month from the DB, and the sheet's formula amounts for months without labelled rows (P2, P4) (2026-12-09: `monthDetail` in src/insights/detail.ts, `cellTerms` / `sheetTerms` in ledger.ts, the cache keeps `terms`; on the real 2026 file every label's terms add up to its total in all 11 filled months; 332 tests)
- [x] 2. "פירוט" matcher: name resolution with choices, optional month, the year view (P1, P3) (2026-12-09: `detailCommand` / `resolveName` in src/chat/detail-menu.ts, matched before the model; several fits → buttons `G:<i>`; a month not reached yet means last year's)
- [x] 3. Reply text and 📋 עוד parts (P2, P5) (2026-12-09: "dd.mm · name · amount", ▸ per label for a block, 📄 for sheet amounts, ⚠️ on a mismatch, "(החודש עוד פתוח)"; parts under 3800 chars behind `G:more`; 335 tests)
- [x] 4. One command list feeding the grouped help, the triggers and Telegram's "/" menu; completeness test (H1-H3) (2026-12-09: src/chat/commands.ts; help in 7 groups with the current year (also v8 Y7); "עזרה", "?", "מה אפשר", /help, /start; 8 "/" commands set at startup (setMyCommands); test sends every example and slash command and checks no model call; 336 tests)
- [x] 5. Optional "פירוט" intent in the prompt with an eval case; tests, typecheck, /code-review (2026-12-09: the prompt intent is left out, the fixed command covers it with no model call and no eval cost; review: 0 important, 3 nits kept (old label names in a block view, January year view, a bare month); 336 tests)
- [x] 6. Notes, push, batch deploy, owner's phone check (2026-12-14: live as revision 00008; owner checked on the phone, "looking good", not every step)
