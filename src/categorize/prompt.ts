import { z } from "zod";
import type { CallRequest } from "../core/types.js";
import { CATEGORIES, type Taxonomy } from "./taxonomy.js";

/** A row as the model sees it: a short id, never the DB id or the transaction hash. */
export interface PromptRow {
  id: string;
  date: string;
  merchant: string;
  amount: number;
  kind: string;
  source: string;
  /** Known merchants spelled closest to this one, "name -> block / label" (spec v10 E3a); only for new merchants. */
  similar?: string[];
}

export interface Example {
  merchant: string;
  amount: number | null;
  category: string;
  subcategory: string;
}

/**
 * Stable instructions. Nothing volatile (dates, run ids, counts) is allowed here or in the cached block,
 * so the prefix is byte-identical across batches and months and prompt caching can reuse it.
 */
export const SYSTEM = `You categorize household bank and credit card transactions of an Israeli family into the rows of their monthly budget sheet.

Each input row has: id, date (YYYY-MM-DD), merchant (as printed by the bank, often Hebrew, sometimes truncated), amount in ILS, kind, source.
Sign convention: a positive amount is money out (expense); a negative amount is money in (income or a refund).
Kinds: purchase, installment, standing_order, direct_debit, fee, refund, cash_withdrawal, check, bit, salary, club, unknown.

For every input row return exactly one output row with the same id:
- category: one of the sheet blocks listed in the reference.
- subcategory: a label from that block's list, copied exactly. Prefer an existing label.
- isNewLabel: true only when no existing label of any block fits; then subcategory is your proposed new label in Hebrew.
- confidence: 0 to 1, your probability that category and subcategory are both what the owner would choose.

Rules:
- A refund goes to the same category and label as the purchase it reverses.
- Salary and other incoming money go to the income block.
- Use the examples: the same merchant gets the same label unless the amount clearly says otherwise.
- When the merchant name gives no real clue, give your best guess with a low confidence. Never invent certainty.
- Return only the structured output.`;

/**
 * Instructions when rows carry "similar" hints (spec v10 E3a). Hints are off in month runs since the 2026-12-10 eval
 * (Haiku label 61.9% without, about 59% with), so the usual prompt stays byte-identical to before v10.
 */
export const SYSTEM_WITH_HINTS = SYSTEM.replace(
  "- When the merchant name gives no real clue",
  "- A row may carry \"similar\": confirmed merchants whose names are spelled closest to it, with their labels. Treat them as a hint only: a close name can be another branch of the same business, or a different business or purpose.\n- When the merchant name gives no real clue",
);

export function cachedBlock(taxonomy: Taxonomy, examples: readonly Example[]): string {
  const blocks = CATEGORIES.map((c) => `${c}: ${(taxonomy[c] ?? []).filter(Boolean).join(" | ")}`).join("\n");
  const shots = [...examples]
    .sort((a, b) => a.merchant.localeCompare(b.merchant, "he") || (a.amount ?? 0) - (b.amount ?? 0))
    .map((e) => `${e.merchant}${e.amount === null ? "" : ` (${e.amount})`} -> ${e.category} / ${e.subcategory}`)
    .join("\n");
  return `Sheet blocks and their labels:\n${blocks}\n\nConfirmed examples (merchant -> block / label):\n${shots}`;
}

export function userBlock(rows: readonly PromptRow[]): string {
  return rows.map((r) => JSON.stringify(r)).join("\n");
}

export const outputSchema = z.object({
  rows: z.array(
    z.object({
      id: z.string(),
      category: z.enum(CATEGORIES),
      subcategory: z.string(),
      isNewLabel: z.boolean(),
      confidence: z.number(),
    }),
  ),
});

export type ModelOutput = z.infer<typeof outputSchema>;

/** The one request shape used by the pipeline and the eval, so both measure the same prompt. */
export function buildRequest(cached: string, rows: readonly PromptRow[]): CallRequest<ModelOutput> {
  return { system: rows.some((r) => r.similar) ? SYSTEM_WITH_HINTS : SYSTEM, cached, user: userBlock(rows), schema: outputSchema, effort: "low", maxTokens: 120 + 60 * rows.length, meta: { rows: rows.length } };
}
