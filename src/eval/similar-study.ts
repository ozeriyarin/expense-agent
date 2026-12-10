import { merchantKeys, type Direction, type MerchantKey, type Neighbour } from "../db/merchant-vectors.js";
import type { TruthRow } from "./truth.js";

/**
 * Threshold study for merchant vectors (spec v10 E4). Leave one month out: each month's merchants that no other month
 * has (the ones the exact lookup cannot file) are matched against the merchants of the other months only.
 */
export interface StudyCase {
  month: string;
  query: MerchantKey;
  /** Rows of that merchant in that month: what filing it would save. */
  rows: number;
  neighbours: Neighbour[];
}

export type Lookup = (query: MerchantKey, direction: Direction, except: ReadonlySet<string>) => Promise<Neighbour[]>;

export async function studyCases(rows: readonly TruthRow[], lookup: Lookup): Promise<StudyCase[]> {
  const monthsOf = new Map<string, Set<string>>();
  for (const r of merchantKeysByMonth(rows)) for (const k of r.keys) {
    const id = `${k.merchant}\u0000${k.direction}`;
    monthsOf.set(id, (monthsOf.get(id) ?? new Set()).add(r.month));
  }
  const all = new Map(merchantKeys(rows).map((k) => [`${k.merchant}\u0000${k.direction}`, k]));
  const out: StudyCase[] = [];
  for (const { month, keys } of merchantKeysByMonth(rows)) {
    // Merchants seen only in this month are unknown when it runs; they are left out of the neighbours.
    const only = new Set(keys.filter((k) => monthsOf.get(`${k.merchant}\u0000${k.direction}`)!.size === 1).map((k) => k.merchant));
    for (const k of keys) {
      if (!only.has(k.merchant)) continue;
      const full = all.get(`${k.merchant}\u0000${k.direction}`)!;
      out.push({ month, query: full, rows: k.rows, neighbours: await lookup(full, k.direction, only) });
    }
  }
  return out;
}

function merchantKeysByMonth(rows: readonly TruthRow[]): Array<{ month: string; keys: MerchantKey[] }> {
  const months = [...new Set(rows.map((r) => r.month))].sort();
  return months.map((month) => ({ month, keys: merchantKeys(rows.filter((r) => r.month === month)) }));
}

const sameLabel = (a: { category: string; subcategory: string }, b: { category: string; subcategory: string }) =>
  a.category === b.category && a.subcategory === b.subcategory;

export interface ThresholdLine {
  threshold: number;
  /** Merchants (and their rows) the high level would file with no model call. */
  filed: number;
  filedRows: number;
  wrong: number;
  wrongRows: number;
  /** Merchants at or above this similarity whose true label is among the 3 neighbours' labels (hint quality). */
  hinted: number;
  hintHit: number;
}

/** Filing needs an unambiguous nearest neighbour; a wrong filing is one whose label differs from the owner's. */
export function thresholdTable(cases: readonly StudyCase[], thresholds: readonly number[]): ThresholdLine[] {
  return thresholds.map((threshold) => {
    const line: ThresholdLine = { threshold, filed: 0, filedRows: 0, wrong: 0, wrongRows: 0, hinted: 0, hintHit: 0 };
    for (const c of cases) {
      const top = c.neighbours[0];
      if (!top || top.similarity < threshold) continue;
      line.hinted += 1;
      if (c.neighbours.some((n) => sameLabel(n, c.query))) line.hintHit += 1;
      if (top.labels !== 1) continue;
      line.filed += 1;
      line.filedRows += c.rows;
      if (!sameLabel(top, c.query)) { line.wrong += 1; line.wrongRows += c.rows; }
    }
    return line;
  });
}

/** The lowest threshold with no wrong filing at it or above (E4); undefined when even the highest one errs. */
export function safeHigh(table: readonly ThresholdLine[]): number | undefined {
  const sorted = [...table].sort((a, b) => a.threshold - b.threshold);
  let safe: number | undefined;
  for (let i = sorted.length - 1; i >= 0; i--) {
    if (sorted.slice(i).some((l) => l.wrong > 0)) break;
    safe = sorted[i]!.threshold;
  }
  return safe;
}
