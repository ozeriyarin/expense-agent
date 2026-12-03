import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Example } from "../categorize/prompt.js";
import { normLabel } from "../export/month-sheet.js";
import type { TruthRow } from "./truth.js";

/** Rolling set (decision 2026-12-03): the latest 12 approved months; older months move to `archive/`, never deleted. */
export const ROLLING_MONTHS = 12;
const MONTH_FILE = /^\d{4}-\d{2}\.jsonl$/;

export function writeMonth(dir: string, month: string, rows: readonly TruthRow[]): { archived: string[] } {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${month}.jsonl`), rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
  const months = readdirSync(dir).filter((f) => MONTH_FILE.test(f)).sort();
  const old = months.slice(0, Math.max(0, months.length - ROLLING_MONTHS));
  if (old.length > 0) {
    mkdirSync(join(dir, "archive"), { recursive: true });
    for (const f of old) renameSync(join(dir, f), join(dir, "archive", f));
  }
  return { archived: old.map((f) => f.slice(0, 7)) };
}

export function readEvalSet(dir: string): TruthRow[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => MONTH_FILE.test(f))
    .sort()
    .flatMap((f) => readFileSync(join(dir, f), "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as TruthRow));
}

/** FNV-1a: a stable bucket per merchant, so the split never changes between runs. */
function bucket(merchant: string): number {
  let h = 0x811c9dc5;
  for (const ch of normLabel(merchant)) h = Math.imul(h ^ ch.codePointAt(0)!, 0x01000193) >>> 0;
  return h % 100;
}

/**
 * Split by merchant (spec): a merchant is either an example or a test row, never both, so the score measures
 * merchants the model has not been shown.
 */
export function splitByMerchant(rows: readonly TruthRow[], testPercent = 50): { train: TruthRow[]; test: TruthRow[] } {
  const train: TruthRow[] = [];
  const test: TruthRow[] = [];
  for (const r of rows) (bucket(r.merchant) < testPercent ? test : train).push(r);
  return { train, test };
}

/** One example per merchant; per merchant and amount when the owner filed the same merchant under different labels. */
export function examplesFrom(rows: readonly TruthRow[]): Example[] {
  const byMerchant = new Map<string, TruthRow[]>();
  for (const r of rows) byMerchant.set(normLabel(r.merchant), [...(byMerchant.get(normLabel(r.merchant)) ?? []), r]);
  const out: Example[] = [];
  for (const group of byMerchant.values()) {
    const labels = new Set(group.map((r) => `${r.category}|${r.subcategory}`));
    const first = group[0]!;
    if (labels.size === 1) out.push({ merchant: first.merchant, amount: null, category: first.category, subcategory: first.subcategory });
    else {
      const seen = new Set<string>();
      for (const r of group) {
        const key = `${r.amount}|${r.category}|${r.subcategory}`;
        if (!seen.has(key)) { seen.add(key); out.push({ merchant: r.merchant, amount: r.amount, category: r.category, subcategory: r.subcategory }); }
      }
    }
  }
  return out;
}
