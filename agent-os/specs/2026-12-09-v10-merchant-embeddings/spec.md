# Spec: merchant embeddings (v10)

Status: approved by the owner 2026-12-09; the owner creates the Voyage key. Roadmap item 7 (old v1 build step 7, made a real mission
by the owner 2026-12-06). The owner's choices of 2026-12-09: Voyage API, two levels, vectors in Turso.

## Problem
A month run files a row with no model call only when its merchant name matches a past month's merchant exactly
(`fileFromHistory`, after `normLabel`). A new spelling of a known merchant ("שופרסל דיל 123" vs "שופרסל דיל 456",
"AMZN Mktp" vs "AMAZON MKTPLACE") goes to the model, costs a call and sometimes becomes a question for the owner.
Months so far: about 40-70 rows per month reach the model.

## Decisions
- E1 **Voyage embeddings** (owner's choice). `voyage-4-lite` (USD 0.02 per million tokens, the first 200 million
  tokens free per account, checked 2026-12-09); merchant names are short, so the whole history is a few thousand
  tokens: about 0 USD. Called with `fetch` from `src/providers/voyage.ts` (no vendor SDK outside src/providers), the
  key in `VOYAGE_API_KEY` (env on the PC, Secret Manager in the cloud). Each call writes a `call_log` row like the
  model calls, so the monthly cap sees it.
- E2 **Vectors in Turso** (owner's choice). Table `merchant_vectors` (normalized merchant, direction in/out, its
  label, how many owner-confirmed rows back it, the vector as `F32_BLOB(<dims>)`) with a `libsql_vector_idx` index,
  queried with `vector_top_k`; the cloud and the PC share it. Filled from the owner-confirmed rows (the eval set);
  each ✓ on a month adds that month's merchants.
- E3 **Two levels** (owner's choice). After the exact lookup, each still-unfiled row's merchant is embedded and its
  nearest known merchant of the same direction found:
  - similarity at or above `HIGH` and the neighbour's label is unambiguous → filed like it, `categorized_by =
    'similar'`, no model call;
  - between `LOW` and `HIGH` → the three nearest merchants and their labels go into the model's request as hints;
  - below `LOW` → as today.
  A filed row shows in the approval message ("דומה ל-…") so the owner sees what was filed this way.
- E3a **Hints only (owner's decision 2026-12-10, after the study).** The study found no safe filing level (even 0.99
  filed a wrong one: the same "העברת ביט" name pays for different things), so nothing is filed by similarity. A row
  whose merchant is new gets up to 3 known merchants at similarity 0.85 or more, with their labels, as `similar` in its
  prompt line; the instructions say they are a hint, not an answer. Kept only if the eval with hints is not worse.
- E4 **Thresholds from data, not guessed.** Before any row is filed this way, a study on the eval set (leave one month
  out: each approved month against the others) reports, per threshold, how many rows would be filed and how many of
  them wrongly. `HIGH` is the lowest value with no wrong filing in the study; the owner approves both values.
- E5 **Measured.** Replay of the approved months (test DB) before and after: model calls, questions to the owner,
  and run time per month, in `evals/results/`.
- E6 **Scope.** Month runs only. The chat path (one message, already one model call that also reads the amount and
  date) is unchanged.

## Owner's part
Create a Voyage AI account and an API key (Claude cannot create accounts), put it in the repo's env file as
`VOYAGE_API_KEY`, and add it to Secret Manager with the deploy step Claude writes for it.

## Acceptance
1. Provider: a fake-fetch test sends the names, reads the vectors, logs tokens and cost; a failed call never stops a
   run (the rows go to the model as today).
2. Table and index exist in the test DB and in Turso; the backfill fills every owner-confirmed merchant once.
3. The threshold study is written to `evals/results/` and the owner approved `HIGH` and `LOW`.
4. A run files the very-close rows with no model call, hints the middle ones, and lists the filed ones in the approval
   message; the eval (`npm run eval`) with hints is not worse than without.
5. Before/after replay report; tests, typecheck, /code-review; the owner's check on December 2026's run.

Cost: about 0 USD for embeddings (free tier); about 0.10 USD for the eval runs with and without hints.
