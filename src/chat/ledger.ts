import { aliasLabel, type Aliases } from "../categorize/taxonomy.js";
import type { Db } from "../db/client.js";
import { BLOCKS, FREE, type SheetSnapshot } from "../export/month-sheet.js";

/** category -> label -> money. Income and savings are positive amounts like every expense. */
export type Totals = Record<string, Record<string, number>>;

/** "YYYY-MM" -> that month's totals as the owner's workbook has them. Only filled months are present. */
export type Ledger = Map<string, Totals>;

/** category -> label -> the separate amounts in the label's cell ("=120+45+300" gives [120, 45, 300]). */
export type Terms = Record<string, Record<string, number[]>>;

export const INCOME = "הכנסות";
export const SAVINGS = "השקעות וחסכונות";

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * One month sheet's totals, read from the item cells, never from the sheet's summary formulas: their cached values
 * can be stale after the agent writes a cell (the November balance cell was, on 2026-12-03).
 */
/** A cell's separate amounts: the terms of a plain "a+b-c" formula, else its one value (spec v9 P4). */
export function cellTerms(value: number, formula: string | undefined): number[] {
  const f = (formula ?? "").replace(/^=/, "").replace(/\s+/g, "");
  if (!/^[-+]?\d+(\.\d+)?([-+]\d+(\.\d+)?)*$/.test(f)) return [round(value)];
  return (f.match(/[-+]?\d+(\.\d+)?/g) ?? []).map(Number).filter((n) => n !== 0).map(round);
}

/** One month sheet's amounts per label, by the item cells' formulas; cells with no money are left out. */
export function sheetTerms(sheet: Record<string, { v?: unknown; f?: string } | unknown>, aliases: Aliases = new Map()): Terms {
  const out: Terms = {};
  for (const block of BLOCKS) {
    for (let row = block.first; row <= block.last; row += 1) {
      const cell = sheet[`${block.valueCol}${row}`] as { v?: unknown; f?: string } | undefined;
      if (typeof cell?.v !== "number" || cell.v === 0) continue;
      const raw = String((sheet[`${block.labelCol}${row}`] as { v?: unknown } | undefined)?.v ?? "").trim() || "ללא שם";
      const label = FREE.test(raw) ? "ללא שם" : aliasLabel(aliases, block.category, raw);
      ((out[block.category] ??= {})[label] ??= []).push(...cellTerms(cell.v, cell.f));
    }
  }
  return out;
}

export function sheetTotals(sheet: SheetSnapshot, aliases: Aliases = new Map()): Totals | null {
  const totals: Totals = {};
  let filled = false;
  for (const block of BLOCKS) {
    for (let row = block.first; row <= block.last; row += 1) {
      const value = sheet[`${block.valueCol}${row}`]?.value;
      if (typeof value !== "number" || value === 0) continue;
      const raw = sheet[`${block.labelCol}${row}`]?.label?.trim() || "ללא שם";
      const label = FREE.test(raw) ? "ללא שם" : aliasLabel(aliases, block.category, raw);
      const byLabel = (totals[block.category] ??= {});
      byLabel[label] = round((byLabel[label] ?? 0) + value);
      filled = true;
    }
  }
  return filled ? totals : null;
}

/** Totals of the categorized DB rows per month, same shape. Money in (negative) counts as positive income. */
export async function dbTotals(db: Db, from: string, to: string): Promise<Map<string, Totals>> {
  const r = await db.execute({
    sql: `SELECT substr(date, 1, 7) AS month, category, subcategory, SUM(CASE WHEN category = ? THEN -amount ELSE amount END) AS total
          FROM transactions WHERE excluded = 0 AND category IS NOT NULL AND category <> '' AND date >= ? AND date <= ?
          GROUP BY month, category, subcategory`,
    args: [INCOME, from, to],
  });
  const out = new Map<string, Totals>();
  for (const row of r.rows) {
    const t = out.get(String(row["month"])) ?? {};
    const byLabel = (t[String(row["category"])] ??= {});
    byLabel[String(row["subcategory"] ?? "ללא שם")] = round(Number(row["total"]));
    out.set(String(row["month"]), t);
  }
  return out;
}

export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.slice(0, 7).split("-").map(Number) as [number, number];
  const end = to.slice(0, 7);
  for (let guard = 0; guard < 240; guard += 1) {
    const key = `${y}-${String(m).padStart(2, "0")}`;
    if (key > end) break;
    out.push(key);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

export interface PeriodTotals {
  /** Per month in the period: where its numbers came from. */
  months: Array<{ month: string; source: "sheet" | "db" | "missing" }>;
  totals: Totals;
  /** month -> totals, for per-month breakdowns. */
  perMonth: Map<string, Totals>;
}

/**
 * Past months come from the workbook (the owner's source of truth); the current month, and a past month the
 * workbook does not have, from the categorized DB rows. A month in neither is reported as missing, never as zero.
 */
export async function periodTotals(db: Db, ledger: Ledger, from: string, to: string, today: string): Promise<PeriodTotals> {
  const current = today.slice(0, 7);
  const fromDb = await dbTotals(db, from, to);
  const months: PeriodTotals["months"] = [];
  const perMonth = new Map<string, Totals>();
  for (const month of monthsBetween(from, to)) {
    if (month > current) continue;
    const sheet = month < current ? ledger.get(month) : undefined;
    const t = sheet ?? fromDb.get(month);
    months.push({ month, source: sheet ? "sheet" : t ? "db" : "missing" });
    if (t) perMonth.set(month, t);
  }
  const totals: Totals = {};
  for (const t of perMonth.values()) {
    for (const [category, labels] of Object.entries(t)) {
      const into = (totals[category] ??= {});
      for (const [label, v] of Object.entries(labels)) into[label] = round((into[label] ?? 0) + v);
    }
  }
  return { months, totals, perMonth };
}

export const sum = (labels: Record<string, number> | undefined) => round(Object.values(labels ?? {}).reduce((s, v) => s + v, 0));

/** The sheet's own balance: income - savings - expenses (decision 2026-12-03, matches the sheet's balance cell). */
export function balanceOf(t: Totals): { income: number; savings: number; expenses: number; balance: number } {
  const income = sum(t[INCOME]);
  const savings = sum(t[SAVINGS]);
  const expenses = round(Object.entries(t).filter(([c]) => c !== INCOME && c !== SAVINGS).reduce((s, [, l]) => s + sum(l), 0));
  return { income, savings, expenses, balance: round(income - savings - expenses) };
}
