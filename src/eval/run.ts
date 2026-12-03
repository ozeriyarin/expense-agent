import { buildRequest, cachedBlock, type Example, type ModelOutput, type PromptRow } from "../categorize/prompt.js";
import { matchRule, type Rule } from "../categorize/rules.js";
import { isKnownLabel, type Taxonomy } from "../categorize/taxonomy.js";
import { runBatches } from "../core/concurrency.js";
import { createCore, LADDERS, PRICING, type CallLogEntry, type Ladder, type Provider, type ProviderName, type Rung, type Step } from "../core/index.js";
import { normLabel } from "../export/month-sheet.js";
import type { TruthRow } from "./truth.js";

export const EVAL_STEPS: Step[] = ["categorize", "escalate"];
const THRESHOLD = 0.8;

interface Pair {
  prompt: PromptRow;
  truth: TruthRow;
}

/** Identical (merchant, amount) pairs are sent once, as in the pipeline; the first truth row is the answer. */
export function testPairs(test: readonly TruthRow[]): Pair[] {
  const seen = new Map<string, Pair>();
  for (const t of test) {
    const key = `${normLabel(t.merchant)}|${t.amount.toFixed(2)}`;
    if (!seen.has(key)) seen.set(key, { truth: t, prompt: { id: `r${seen.size + 1}`, date: t.date, merchant: t.merchant, amount: t.amount, kind: t.kind, source: t.source } });
  }
  return [...seen.values()];
}

export interface RungReport {
  step: Step;
  provider: ProviderName;
  model: string;
  pairs: number;
  answered: number;
  categoryAccuracy: number;
  subcategoryAccuracy: number;
  /** Share of pairs the pipeline would accept (confidence >= 0.8 and a known label). */
  acceptedShare: number;
  /** Label accuracy among the accepted ones: the number the 0.8 threshold depends on. */
  acceptedAccuracy: number;
  p50Ms: number;
  p95Ms: number;
  costUsd: number;
  cacheHitRate: number;
  failedBatches: number;
}

export interface EvalInput {
  test: readonly TruthRow[];
  taxonomy: Taxonomy;
  examples: readonly Example[];
  providers: Partial<Record<ProviderName, Provider>>;
  hardUsd: number;
  ladders?: Record<Step, Ladder>;
  steps?: Step[];
  batchSize?: number;
  concurrency?: number;
}

const ratio = (a: number, b: number) => (b === 0 ? 0 : a / b);
function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!;
}

/** Every step against every rung of its ladder (spec): one rung at a time, so each number belongs to one model. */
export async function runEval(input: EvalInput): Promise<RungReport[]> {
  const ladders = input.ladders ?? LADDERS;
  const pairs = testPairs(input.test);
  const cached = cachedBlock(input.taxonomy, input.examples);
  const reports: RungReport[] = [];
  let spent = 0;
  for (const step of input.steps ?? EVAL_STEPS) {
    for (const rung of ladders[step]) {
      if (!input.providers[rung.provider]) continue;
      const log: CallLogEntry[] = [];
      const single: Ladder = [{ ...rung, maxRetries: Math.min(rung.maxRetries, 1) }];
      const core = createCore({
        providers: input.providers,
        budget: { softUsd: Math.max(0, input.hardUsd - spent) * 0.8, hardUsd: Math.max(0, input.hardUsd - spent) },
        ladders: { ...ladders, [step]: single },
        log: (e) => log.push(e),
      });
      const answers = new Map<string, ModelOutput["rows"][number]>();
      const outcome = await runBatches(pairs, { batchSize: input.batchSize ?? 20, concurrency: input.concurrency ?? 4 }, async (batch, _i, signal) => {
        const r = await core.call<ModelOutput>(step, buildRequest(cached, batch.map((p) => p.prompt)), signal);
        for (const a of r.output.rows) answers.set(a.id, a);
      });
      let cat = 0, sub = 0, accepted = 0, acceptedRight = 0;
      for (const p of pairs) {
        const a = answers.get(p.prompt.id);
        if (!a) continue;
        const catOk = a.category === p.truth.category;
        const subOk = catOk && a.subcategory.trim() === p.truth.subcategory;
        if (catOk) cat += 1;
        if (subOk) sub += 1;
        if (a.confidence >= THRESHOLD && !a.isNewLabel && isKnownLabel(input.taxonomy, a.category, a.subcategory.trim())) {
          accepted += 1;
          if (subOk) acceptedRight += 1;
        }
      }
      const cost = log.reduce((s, e) => s + e.costUsd, 0);
      spent += cost;
      const read = log.reduce((s, e) => s + e.usage.cacheReadTokens, 0);
      const allIn = log.reduce((s, e) => s + e.usage.inputTokens + e.usage.cacheReadTokens + e.usage.cacheWriteTokens, 0);
      reports.push({
        step, provider: rung.provider, model: rung.model, pairs: pairs.length, answered: answers.size,
        categoryAccuracy: ratio(cat, pairs.length), subcategoryAccuracy: ratio(sub, pairs.length),
        acceptedShare: ratio(accepted, pairs.length), acceptedAccuracy: ratio(acceptedRight, accepted),
        p50Ms: percentile(log.map((e) => e.latencyMs), 50), p95Ms: percentile(log.map((e) => e.latencyMs), 95),
        costUsd: cost, cacheHitRate: ratio(read, allIn), failedBatches: outcome.errors.length,
      });
    }
  }
  return reports;
}

/** Rough token count: about 2 characters per token for mixed Hebrew and Latin text (measured numbers replace it). */
export const approxTokens = (text: string) => Math.ceil(text.length / 2);

export interface Estimate {
  pairs: number;
  calls: number;
  prefixTokens: number;
  perRung: Array<{ step: Step; model: string; usd: number }>;
  totalUsd: number;
}

/**
 * What a full matrix run costs, before any call. Up to `concurrency` first calls write the cache, the rest read it;
 * output is taken at 60 tokens a row and everything gets a 1.5x margin for thinking and tokenizer error.
 */
export function estimateEval(test: readonly TruthRow[], taxonomy: Taxonomy, examples: readonly Example[], ladders: Record<Step, Ladder> = LADDERS, steps: Step[] = EVAL_STEPS, batchSize = 20, concurrency = 4): Estimate {
  const pairs = testPairs(test);
  const cached = cachedBlock(taxonomy, examples);
  const sample = buildRequest(cached, pairs.slice(0, 1).map((p) => p.prompt));
  const prefixTokens = approxTokens((sample.system ?? "") + (sample.cached ?? ""));
  const calls = Math.ceil(pairs.length / batchSize);
  const userTokens = approxTokens(pairs.map((p) => JSON.stringify(p.prompt)).join("\n"));
  const cost = (rung: Rung) => {
    const p = PRICING[rung.model];
    if (!p || calls === 0) return 0;
    const writes = Math.min(calls, concurrency);
    const usd = (writes * prefixTokens * p.cacheWrite + (calls - writes) * prefixTokens * p.cacheRead + userTokens * p.input + 60 * pairs.length * p.output) / 1_000_000;
    return usd * 1.5;
  };
  const perRung = steps.flatMap((step) => ladders[step].map((rung) => ({ step, model: rung.model, usd: cost(rung) })));
  return { pairs: pairs.length, calls, prefixTokens, perRung, totalUsd: perRung.reduce((s, r) => s + r.usd, 0) };
}

const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

export function formatReport(reports: readonly RungReport[]): string {
  const head = "| Step | Model | Pairs | Category | Label | Accepted | Accepted right | p50 | p95 | Cost USD | Cache hits | Failed batches |";
  const rows = reports.map((r) =>
    `| ${r.step} | ${r.model} | ${r.pairs} | ${pct(r.categoryAccuracy)} | ${pct(r.subcategoryAccuracy)} | ${pct(r.acceptedShare)} | ${pct(r.acceptedAccuracy)} | ${r.p50Ms} ms | ${r.p95Ms} ms | ${r.costUsd.toFixed(4)} | ${pct(r.cacheHitRate)} | ${r.failedBatches} |`);
  return [head, "|---|---|---|---|---|---|---|---|---|---|---|---|", ...rows].join("\n");
}

export interface RuleConflict {
  row: TruthRow;
  rule: Rule;
}

/** Rules answer with confidence 1 and never reach a model, so a rule that disagrees with the owner's sheet is a bug. */
export function ruleConflicts(rows: readonly TruthRow[], rules: readonly Rule[]): { covered: number; conflicts: RuleConflict[] } {
  let covered = 0;
  const conflicts: RuleConflict[] = [];
  for (const row of rows) {
    const rule = matchRule(rules, { merchant: row.merchant, amount: row.amount, txnHash: "" });
    if (!rule || rule.category === "") continue;
    covered += 1;
    if (rule.category !== row.category || rule.subcategory !== row.subcategory) conflicts.push({ row, rule });
  }
  return { covered, conflicts };
}
