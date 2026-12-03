# Spec: categorizer + eval harness (milestone 3)

Status: pipeline and eval harness built on the fake provider (2026-12-03); first real run waits for the owner. No real values in this file.

## Goal
Every row of a month gets a category (one of the 12 sheet blocks) and a sub-category (a row label of that block),
or becomes a question for the owner. Measured accuracy, latency and cost per model rung, at about 0.01 USD per month
for categorizing.

## Inputs
- Deduped rows of the month (`src/dedup`), stored in `transactions` (columns `category`, `subcategory`,
  `confidence`, `categorized_by` already exist).
- Taxonomy: the 12 blocks plus every row label used in the filled months of the workbooks (133 labels today),
  read from the sheets, never typed by hand.
- Merchant map (private seed, `EXPENSE_DATA_DIR/seed/merchant-map.csv`): pattern, optional amount, category,
  sub-category, note.
- Owner answers from the question queue.

## Pipeline (deterministic first, model last)
1. **Kind rules (free).** Settlements and other excluded rows keep their outcome; zero rows stay DB only.
2. **Merchant map (free).** Pattern match, and when the rule names an amount, merchant + amount. Confidence 1,
   `categorized_by = rule`. A rule without an amount covers one direction: income rules money in, the rest money
   out. Renamed labels are read through the private alias list (`seed/label-aliases.csv`).
3. **Model, Sonnet 5.5 first (decision 2026-12-03, from the eval; Haiku 5.5 and Gemini are the fallbacks).** Only rows
   no rule covered. Identical (merchant, amount) pairs are sent once. Batches of 20 rows: one warm-up call, then the
   rest 4 at a time, so every later call reads the prompt cache. Effort `low` with the default adaptive thinking
   (Sonnet 5.5 rejects disabled thinking with a 400). Structured output (zod):
   `{ id, category (enum of 12), subcategory, isNewLabel, confidence }`.
4. **Always-ask rows.** Money moved to a person (Bit, PayBox, cheque, bank transfer) is never accepted from a model;
   it becomes a question with the guess offered first, unless a rule covers it. An optional second pass on the
   escalate ladder exists (`escalate: true`) but is off.
5. **Question.** Still under the threshold after escalation: a question for the owner (`questions` table).
   The export never runs with open questions (completeness gate).
6. **Persist per batch.** Each batch's results are written to the DB as soon as they arrive, so a failed run
   resumes from the rows that still have no category. No row is categorized twice. A batch that fails on every
   rung leaves its rows pending (not a question); the next run picks them up.

## Prompt layout (for prompt caching)
```
system (cached):   rules, output format, sign conventions          ~800 tokens
cached block:      taxonomy: 12 blocks x their labels               ~1,000 tokens
                   few-shot: confirmed merchant -> label examples  ~3,000 tokens
user (volatile):   20 rows: id, date, merchant, amount, kind, card  ~500 tokens
```
The prefix is far above the cache minimum of Haiku 5.5 and Sonnet 5.5 (a few hundred tokens). Nothing volatile (dates, run ids)
goes before the rows. `cache_read_input_tokens` is asserted in an integration test and shown on the status panel.

## Corrections (decision 2026-12-03)
A correction asks its scope (this row / this merchant / this merchant at this amount) and then updates the merchant
map, the few-shot block (next run, so the cache is rebuilt once per month, not per correction) and the eval set.

## Eval harness
- `npm run eval`: every step against every rung of its ladder (categorize: Haiku, Gemini Flash; escalate: Sonnet,
  Haiku, Gemini Flash). Prints accuracy (category, sub-category), p50/p95 latency, cost, cache hit rate.
- Ground truth: owner-confirmed rows, private, in `EXPENSE_DATA_DIR/eval/`. The repo holds a small synthetic set
  used by the unit tests with the fake provider.
- Split by merchant: a merchant in the few-shot block never appears in the eval rows, so the score measures
  unseen merchants, which is what the model is for.
- Rolling set (decision 2026-12-03): every approved month joins the eval set; it keeps the latest 12 months.
- Every correction becomes a merchant-map rule; a one-row correction is a rule bound to that transaction.
- `npm run eval -- build <month> <exportsDir>` makes the month's truth from the owner's sheet: every formula
  component is matched to one transaction with the same sheet value. A component is taken only when its candidates
  share one merchant, or exactly one of them is already matched to the same line; the rest are counted as ambiguous
  and skipped, never guessed.
- `npm run eval` (no flag) never calls a model: it prints the estimate per rung, writes a private prompt preview,
  and lists merchant-map rules that disagree with the sheet (a rule answers with confidence 1, so a conflict is a bug).
- `npm run eval -- run --max-usd <usd>` is the real run; refused when the estimate is above the cap.
- Estimate for October + November: about 0.31 USD for the full matrix with a 1.5x margin (Sonnet about two thirds).

## Cost estimate (to be replaced by measurements)
About 170 rows a month, about half covered by rules, about 5 Haiku calls and one Sonnet call: under 0.05 USD a month.

## Out of scope
Chat path (milestone 4), reports (6), embeddings (7).

## Open decisions (owner)
1. ~~New merchant~~ decided 2026-12-03: a question only when the model is unsure; new merchants are listed at the top of the review copy.
2. ~~Confidence threshold~~ decided 2026-12-03: 0.8, measured by the eval and tunable.
3. ~~Eval data~~ decided 2026-12-03: October and November plus January to April 2026 (dry run scored against the owner's sheet).

## Fixes found while writing this spec
- `src/core/pricing.ts`: Sonnet 5.5 cache reads are 0.10 USD per million, not 0.20.
