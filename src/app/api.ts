import { CATEGORIES } from "../categorize/taxonomy.js";
import { balanceOf, periodTotals, sum, type Ledger, type Terms, type Totals } from "../chat/ledger.js";
import type { Db } from "../db/client.js";
import { budgetsFor } from "../db/budgets.js";
import { compareMonth, type Line } from "../insights/compare.js";
import { monthDetail, type MonthDetail } from "../insights/detail.js";

// The dashboard's read-only JSON (spec v14 D1, D4): the same functions the chat answers with, never a write.

export interface AppDeps {
  db: Db;
  ledger: Ledger;
  terms: Map<string, Terms>;
  /** Today in Israel, YYYY-MM-DD. */
  today: () => string;
  /** Re-reads the workbook if it changed, as the chat does before a ledger answer. */
  refreshLedger?: () => Promise<unknown>;
}

type Source = "sheet" | "db" | "missing";

export interface YearMonth { month: string; source: Source; income: number | null; savings: number | null; expenses: number | null; balance: number | null }
export interface YearView {
  year: number;
  months: YearMonth[];
  /** Blocks in sheet order with the labels seen this year or last year, for the trend picker. */
  blocks: Array<{ category: string; labels: string[] }>;
}

export interface MonthBlock { category: string; total: number; labels: Array<{ label: string; total: number }> }
export interface MonthView {
  month: string;
  source: Source;
  blocks: MonthBlock[];
  budget: { has: boolean; blocks: Line[]; labels: Line[] };
}

export interface TrendView { year: number; category: string; label: string | null; points: Array<{ month: string; value: number | null; lastYear: number | null }> }

export type ApiResult = { status: 200; json: YearView | MonthView | MonthDetail | TrendView } | { status: 400 | 404; json: { error: string } };

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const YEAR = /^20\d\d$/;
const yearMonths = (year: number) => Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
const bad = (error: string): ApiResult => ({ status: 400, json: { error } });

/** One block or label's amount in a month's totals. */
const pick = (t: Totals | undefined, category: string, label: string | null) =>
  t ? (label === null ? sum(t[category]) : Math.round((t[category]?.[label] ?? 0) * 100) / 100) : 0;

export function appApi(deps: AppDeps) {
  const { db } = deps;
  const yearTotals = (year: number) => periodTotals(db, deps.ledger, `${year}-01-01`, `${year}-12-31`, deps.today());

  async function year(y: number): Promise<YearView> {
    const [now, before] = await Promise.all([yearTotals(y), yearTotals(y - 1)]);
    const sources = new Map(now.months.map((m) => [m.month, m.source]));
    const months = yearMonths(y).map((month): YearMonth => {
      const t = now.perMonth.get(month);
      const b = t ? balanceOf(t) : null;
      return { month, source: sources.get(month) ?? "missing", income: b?.income ?? null, savings: b?.savings ?? null, expenses: b?.expenses ?? null, balance: b?.balance ?? null };
    });
    const blocks = CATEGORIES.map((category) => ({
      category,
      labels: [...new Set([...Object.keys(now.totals[category] ?? {}), ...Object.keys(before.totals[category] ?? {})])].sort((a, b) => a.localeCompare(b, "he")),
    }));
    return { year: y, months, blocks };
  }

  async function month(m: string): Promise<MonthView> {
    const p = await periodTotals(db, deps.ledger, `${m}-01`, `${m}-31`, deps.today());
    const t = p.perMonth.get(m);
    const blocks = CATEGORIES.flatMap((category): MonthBlock[] => {
      const labels = Object.entries(t?.[category] ?? {}).filter(([, v]) => v !== 0).map(([label, total]) => ({ label, total })).sort((a, b) => b.total - a.total);
      return labels.length ? [{ category, total: sum(t?.[category]), labels }] : [];
    });
    // An open month is not in the workbook yet: compare the DB totals the chat would show for it.
    const budgets = await budgetsFor(db, m);
    const ledger = !deps.ledger.has(m) && t ? new Map(deps.ledger).set(m, t) : deps.ledger;
    const insights = compareMonth(ledger, budgets, m);
    return {
      month: m,
      source: p.months[0]?.source ?? "missing",
      blocks,
      budget: { has: budgets.length > 0, blocks: insights.blocks.filter((l) => l.budget !== null), labels: insights.labels.filter((l) => l.budget !== null) },
    };
  }

  async function trend(y: number, category: string, label: string | null): Promise<TrendView> {
    const [now, before] = await Promise.all([yearTotals(y), yearTotals(y - 1)]);
    const value = (p: typeof now, month: string) => (p.perMonth.has(month) ? pick(p.perMonth.get(month), category, label) : null);
    const points = yearMonths(y).map((month) => ({ month, value: value(now, month), lastYear: value(before, `${y - 1}${month.slice(4)}`) }));
    return { year: y, category, label, points };
  }

  /** `path` is the part after /api/; `query` the raw search string. */
  return async function handle(path: string, query: string): Promise<ApiResult> {
    const q = new URLSearchParams(query);
    const category = q.get("category");
    const label = q.get("label") || null;
    if (category !== null && !CATEGORIES.includes(category)) return bad("category");
    if (label !== null && label.length > 100) return bad("label");
    if (path === "year" || path === "trend") {
      const y = q.get("year") ?? deps.today().slice(0, 4);
      if (!YEAR.test(y)) return bad("year");
      // Only the views' first loads re-check the workbook; taps that follow use what is in memory.
      if (path === "year") { await deps.refreshLedger?.(); return { status: 200, json: await year(Number(y)) }; }
      if (!category) return bad("category");
      return { status: 200, json: await trend(Number(y), category, label) };
    }
    if (path === "month" || path === "detail") {
      const m = q.get("month") ?? "";
      if (!MONTH.test(m)) return bad("month");
      if (path === "month") { await deps.refreshLedger?.(); return { status: 200, json: await month(m) }; }
      if (!category) return bad("category");
      // The whole block, then one label by name: rows with no label are grouped as "ללא שם", as the month view shows them.
      const d = await monthDetail(db, deps.ledger, deps.terms, m, category, null);
      if (label === null) return { status: 200, json: d };
      const labels = d.labels.filter((l) => l.label === label);
      return { status: 200, json: { ...d, labels, total: Math.round(labels.reduce((s, l) => s + l.total, 0) * 100) / 100 } };
    }
    return { status: 404, json: { error: "not found" } };
  };
}
