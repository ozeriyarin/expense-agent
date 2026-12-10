import { runBatches } from "../core/concurrency.js";
import type { Core, Step } from "../core/index.js";
import { normLabel } from "../export/month-sheet.js";
import { buildRequest, cachedBlock, type Example, type ModelOutput, type PromptRow } from "./prompt.js";
import { matchRule, type Rule } from "./rules.js";
import { isKnownLabel, type Taxonomy } from "./taxonomy.js";

export const CONFIDENCE_THRESHOLD = 0.8;

/** A transaction that still has no category (excluded rows never reach the categorizer). */
export interface CatRow {
  id: number;
  txnHash: string;
  date: string;
  merchant: string;
  amount: number;
  kind: string;
  source: string;
}

export type CategorizedBy = "rule" | "model" | "escalated";

export interface Categorized {
  id: number;
  category: string;
  subcategory: string;
  confidence: number;
  by: CategorizedBy;
}

export interface Guess {
  category: string;
  subcategory: string;
  isNewLabel: boolean;
  confidence: number;
}

export interface CategoryQuestion {
  id: number;
  /** The strongest model's guess, offered first; null when no model answered for this row. */
  guess: Guess | null;
}

export interface CategorizeDeps {
  core: Core;
  taxonomy: Taxonomy;
  rules: readonly Rule[];
  examples: readonly Example[];
  /** Called once per finished batch, so a failed run resumes from the rows still without a category. */
  save: (rows: Categorized[]) => Promise<void>;
  threshold?: number;
  /** Second pass on the escalate ladder for unsure rows. Off since Sonnet 5.5 runs first (decision 2026-12-03). */
  escalate?: boolean;
  batchSize?: number;
  concurrency?: number;
  signal?: AbortSignal;
  /** Close known merchants for the new ones, keyed by `hintKey` (spec v10 E3a); a failure only drops the hints. */
  hints?: (queries: Array<{ merchant: string; direction: "in" | "out" }>) => Promise<Map<string, string[]>>;
  log?: (line: string) => void;
}

export interface CategorizeResult {
  categorized: Categorized[];
  /** Matched a rule with an empty category: not a sheet line, stays in the DB only. */
  ignored: number[];
  questions: CategoryQuestion[];
  /** Rows whose batch failed on every rung; they stay uncategorized and the next run picks them up. */
  pending: number[];
  /** Merchants seen for the first time this run (no rule, no example): listed at the top of the review copy. */
  newMerchants: string[];
  modelCalls: number;
}

interface Group {
  key: string;
  rows: CatRow[];
  prompt: PromptRow;
}

/**
 * Money moved to a person (Bit, PayBox, a cheque, a bank transfer) says nothing about what it paid for, so it is
 * always asked unless a merchant-map rule covers it (decision 2026-12-03). The model's guess is still offered first.
 */
export function alwaysAsk(row: Pick<CatRow, "merchant" | "kind">): boolean {
  if (row.kind === "bit" || row.kind === "check" || row.kind === "transfer") return true;
  return /(^|[^a-z])bit([^a-z]|$)|paybox|פייבוקס|(^|\s)ביט(\s|$)/i.test(row.merchant);
}

const groupKey = (r: CatRow) => `${normLabel(r.merchant)}|${r.amount.toFixed(2)}`;

/**
 * Deterministic first, model last (spec 2026-12-03-v3-categorizer):
 * rules -> one Haiku call per 20 unique (merchant, amount) pairs, 4 in parallel -> Sonnet for the unsure ones
 * -> a question for the owner for whatever is still unsure. Zero-amount rows stay DB only.
 */
export async function categorize(rows: readonly CatRow[], deps: CategorizeDeps): Promise<CategorizeResult> {
  const threshold = deps.threshold ?? CONFIDENCE_THRESHOLD;
  const result: CategorizeResult = { categorized: [], ignored: [], questions: [], pending: [], newMerchants: [], modelCalls: 0 };

  // 1. Rules (free).
  const byRule: Categorized[] = [];
  const rest: CatRow[] = [];
  for (const row of rows) {
    if (row.amount === 0) continue;
    const rule = matchRule(deps.rules, row);
    if (!rule) rest.push(row);
    else if (rule.category === "") result.ignored.push(row.id);
    else byRule.push({ id: row.id, category: rule.category, subcategory: rule.subcategory, confidence: 1, by: "rule" });
  }
  if (byRule.length > 0) {
    await deps.save(byRule);
    result.categorized.push(...byRule);
  }

  // 2. Identical (merchant, amount) pairs are sent once.
  const groups = new Map<string, Group>();
  for (const row of rest) {
    const key = groupKey(row);
    const g = groups.get(key);
    if (g) g.rows.push(row);
    else groups.set(key, { key, rows: [row], prompt: { id: `r${groups.size + 1}`, date: row.date, merchant: row.merchant, amount: row.amount, kind: row.kind, source: row.source } });
  }
  const known = new Set(deps.examples.map((e) => normLabel(e.merchant)));
  result.newMerchants = [...new Set(rest.filter((r) => !known.has(normLabel(r.merchant))).map((r) => r.merchant))].sort();
  if (deps.hints) {
    const direction = (r: CatRow) => (r.amount < 0 ? "in" as const : "out" as const);
    const fresh = [...groups.values()].filter((g) => !known.has(normLabel(g.rows[0]!.merchant)));
    try {
      const hints = await deps.hints(fresh.map((g) => ({ merchant: g.rows[0]!.merchant, direction: direction(g.rows[0]!) })));
      for (const g of fresh) {
        const similar = hints.get(`${normLabel(g.rows[0]!.merchant)}\u0000${direction(g.rows[0]!)}`);
        if (similar) g.prompt.similar = similar;
      }
      deps.log?.(`similar merchants: hints for ${fresh.filter((g) => g.prompt.similar).length} of ${fresh.length} new`);
    } catch (e) {
      deps.log?.(`similar merchants failed, no hints: ${String(e)}`);
    }
  }

  const cached = cachedBlock(deps.taxonomy, deps.examples);
  const accept = (g: Guess, group: Group) =>
    !alwaysAsk(group.rows[0]!) && g.confidence >= threshold && !g.isNewLabel && isKnownLabel(deps.taxonomy, g.category, g.subcategory);

  const pass = async (step: Step, items: Group[], by: CategorizedBy) => {
    const unsure: Array<{ group: Group; guess: Guess | null }> = [];
    const outcome = await runBatches(
      items,
      { batchSize: deps.batchSize ?? 20, concurrency: deps.concurrency ?? 4, warmup: true, ...(deps.signal && { signal: deps.signal }) },
      async (batch, _i, signal) => {
        result.modelCalls += 1;
        const r = await deps.core.call<ModelOutput>(step, buildRequest(cached, batch.map((g) => g.prompt)), signal);
        const answers = new Map(r.output.rows.map((a) => [a.id, a]));
        const done: Categorized[] = [];
        const notYet: typeof unsure = [];
        for (const group of batch) {
          const a = answers.get(group.prompt.id);
          const guess: Guess | null = a ? { category: a.category, subcategory: a.subcategory.trim(), isNewLabel: a.isNewLabel, confidence: Math.min(1, Math.max(0, a.confidence)) } : null;
          if (guess && accept(guess, group)) {
            for (const row of group.rows) done.push({ id: row.id, category: guess.category, subcategory: guess.subcategory, confidence: guess.confidence, by });
          } else notYet.push({ group, guess });
        }
        if (done.length > 0) await deps.save(done);
        result.categorized.push(...done);
        unsure.push(...notYet);
      },
    );
    const size = deps.batchSize ?? 20;
    const failed = outcome.errors.flatMap((e) => items.slice(e.index * size, (e.index + 1) * size));
    return { unsure, failed };
  };

  // 3. The categorize ladder (Sonnet 5.5 first since the 2026-12-03 eval).
  const first = await pass("categorize", [...groups.values()], "model");
  result.pending.push(...first.failed.flatMap((g) => g.rows.map((r) => r.id)));

  // 4. Optional second pass on the escalate ladder; 5. still unsure -> question with the best guess.
  // A failed escalation stays pending. Rows that always ask skip the second pass: no model can know them.
  const toEscalate = deps.escalate ? first.unsure.filter((u) => !alwaysAsk(u.group.rows[0]!)) : [];
  const escalated = new Set(toEscalate.map((u) => u.group.key));
  for (const u of first.unsure) if (!escalated.has(u.group.key)) for (const row of u.group.rows) result.questions.push({ id: row.id, guess: u.guess });
  if (toEscalate.length > 0) {
    const first = { unsure: toEscalate };
    const second = await pass("escalate", first.unsure.map((u) => u.group), "escalated");
    const firstGuess = new Map(first.unsure.map((u) => [u.group.key, u.guess]));
    for (const u of second.unsure) for (const row of u.group.rows) result.questions.push({ id: row.id, guess: u.guess ?? firstGuess.get(u.group.key) ?? null });
    result.pending.push(...second.failed.flatMap((g) => g.rows.map((r) => r.id)));
  }
  return result;
}

export { taxonomyFromSheets, isKnownLabel, CATEGORIES, type Taxonomy } from "./taxonomy.js";
export { parseRules, serializeRules, matchRule, type Rule } from "./rules.js";
export type { Example, PromptRow } from "./prompt.js";
