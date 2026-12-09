# Tasks: merchant embeddings (v10)

Code tasks are ticked when green; task 7, the last, is done only after the owner's check on December 2026's run.

- [x] 1. Voyage provider in src/providers (fetch, key from env, call_log row, fake-fetch tests) (E1) (2026-12-09: src/providers/voyage.ts, voyage-4-lite, batches of 128, call_log row per batch, key masked in errors; 3 tests)
- [ ] 2. `merchant_vectors` table and vector index; backfill from the eval set; adding a month's merchants after ✓ (E2) (2026-12-09 code done: merchant_vectors F32_BLOB(1024) + libsql_vector_idx, `npm run embed` backfill, ✓ adds new merchants; deploy step voyage-key; waits for the owner's key to fill Turso)
- [ ] 3. Threshold study on the eval set, leave one month out; report in evals/results; owner approves HIGH and LOW (E4)
- [ ] 4. Month run: file very-close rows with no model call, hints for the middle band, "דומה ל-…" in the approval message (E3)
- [ ] 5. Eval with and without hints; before/after replay of the approved months (E5)
- [ ] 6. Tests, typecheck, /code-review; deploy step for the secret
- [ ] 7. Notes, push, batch deploy, owner's check on December 2026's run
