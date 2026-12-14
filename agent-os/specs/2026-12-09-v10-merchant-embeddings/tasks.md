# Tasks: merchant embeddings (v10)

Code tasks are ticked when green; task 7, the last, is done only after the owner's check on December 2026's run.

- [x] 1. Voyage provider in src/providers (fetch, key from env, call_log row, fake-fetch tests) (E1) (2026-12-09: src/providers/voyage.ts, voyage-4-lite, batches of 128, call_log row per batch, key masked in errors; 3 tests)
- [x] 2. `merchant_vectors` table and vector index; backfill from the eval set; adding a month's merchants after ✓ (E2) (2026-12-09 code done: merchant_vectors F32_BLOB(1024) + libsql_vector_idx, `npm run embed` backfill, ✓ adds new merchants; deploy step voyage-key; waits for the owner's key to fill Turso)
- [x] 3. Threshold study on the eval set, leave one month out; report in evals/results; owner approves HIGH and LOW (E4) (2026-12-10: 422 merchants embedded for 0.00006 USD; no safe filing level, even 0.99 files a wrong one; owner chose hints only)
- [x] 4. Month run: file very-close rows with no model call, hints for the middle band, "דומה ל-…" in the approval message (E3) (2026-12-10: changed to hints only (E3a); built, then off by default: SIMILAR_HINTS=on turns them on)
- [x] 5. Eval with and without hints; before/after replay of the approved months (E5) (2026-12-10, Haiku only, owner's choice, 0.055 USD: label 61.9% without hints, 56.1% and 51.7% with (1 and 3 failed batches); owner: hints off, keep the rest; a Sonnet check (~0.9 USD) can follow in January)
- [x] 6. Tests, typecheck, /code-review; deploy step for the secret (2026-12-10: reviewed together with v11, 2 fixes; `-Step voyage-key` in scripts)
- [x] 7. Notes, push, batch deploy, owner's check on December 2026's run (2026-12-14: closed by the owner; the ✓-adds-vectors check on December rides with v6 task 17 on or after 2027-01-01)
