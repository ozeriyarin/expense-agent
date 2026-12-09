import { CATEGORIES } from "../categorize/taxonomy.js";
import { INCOME, SAVINGS, sum, type Ledger, type Totals } from "../chat/ledger.js";
import type { Budget } from "../db/budgets.js";

/** expense: under budget is good; savings: the budget is a target, more is good; income: the block's budget is the
 * expected income, more is good, its labels have none (spec v7d D1). */
export type Kind = "expense" | "savings" | "income";

export interface Line {
  category: string;
  /** null for the whole block. */
  subcategory: string | null;
  kind: Kind;
  actual: number;
  budget: number | null;
  /** actual - budget. */
  diff: number | null;
  /** actual as a whole percent of the budget. */
  pct: number | null;
  last: number | null;
  vsLast: number | null;
  average: number | null;
  vsAverage: number | null;
  /** The same month a year earlier, when the ledger has it. */
  lastYear: number | null;
  vsLastYear: number | null;
}

export interface Move { category: string; subcategory: string; change: number }

export interface MonthInsights {
  month: string;
  /** The closed month before `month` the ledger has, or null. */
  lastMonth: string | null;
  /** The up-to-3 closed months the average is taken over, oldest first. */
  averageOver: string[];
  /** The same month a year earlier, when the ledger has it. */
  lastYearMonth: string | null;
  /** One line per block in sheet order, income included. */
  blocks: Line[];
  /** Labels with their own budget, and every income line. */
  labels: Line[];
  /** The 3 expense labels that moved most vs last month. */
  moves: Move[];
  /** The 3 income lines that moved most vs last month. */
  incomeMoves: Move[];
}

const round = (n: number) => Math.round(n * 100) / 100;
const kindOf = (category: string): Kind => (category === INCOME ? "income" : category === SAVINGS ? "savings" : "expense");

/** Months before the current one that the workbook has, oldest first. */
export function closedMonths(ledger: Ledger, today: string): string[] {
  const current = today.slice(0, 7);
  return [...ledger.keys()].filter((m) => m < current).sort();
}

export function lastClosedMonth(ledger: Ledger, today: string): string | null {
  return closedMonths(ledger, today).at(-1) ?? null;
}

/** Starting budgets (spec v7 B6, v7d D1): the expected income, each expense block and the savings block, each the
 * average over the last 3 closed months, to tens. */
export function averageBudgets(ledger: Ledger, today: string): { months: string[]; budgets: Array<{ category: string; amount: number }> } {
  const months = closedMonths(ledger, today).slice(-3);
  const budgets = months.length === 0 ? [] : CATEGORIES
    .map((category) => ({ category, amount: Math.round(months.reduce((s, m) => s + sum(ledger.get(m)?.[category]), 0) / months.length / 10) * 10 }))
    // The savings target stays even at 0, so it can be set with ✏️ (spec v7d D3).
    .filter((b) => b.amount > 0 || b.category === SAVINGS);
  return { months, budgets };
}

/** "2026-03" -> "2025-03". */
export const yearBefore = (month: string) => `${Number(month.slice(0, 4)) - 1}${month.slice(4)}`;

function line(category: string, subcategory: string | null, budget: number | null, pick: (t: Totals | undefined) => number,
  month: Totals | undefined, last: Totals | undefined, prior: Array<Totals | undefined>, yearAgo: Totals | undefined): Line {
  const kind = kindOf(category);
  const actual = pick(month);
  const b = kind === "income" && subcategory !== null ? null : budget;
  const lastValue = last ? pick(last) : null;
  const average = prior.length ? round(prior.reduce((s, t) => s + pick(t), 0) / prior.length) : null;
  const lastYear = yearAgo ? pick(yearAgo) : null;
  return {
    category, subcategory, kind, actual, budget: b,
    diff: b === null ? null : round(actual - b),
    pct: b ? Math.round((actual / b) * 100) : null,
    last: lastValue, vsLast: lastValue === null ? null : round(actual - lastValue),
    average, vsAverage: average === null ? null : round(actual - average),
    lastYear, vsLastYear: lastYear === null ? null : round(actual - lastYear),
  };
}

function topMoves(month: Totals | undefined, last: Totals | undefined, categories: string[]): Move[] {
  if (!last) return [];
  const moves: Move[] = [];
  for (const category of categories) {
    const labels = new Set([...Object.keys(month?.[category] ?? {}), ...Object.keys(last[category] ?? {})]);
    for (const subcategory of labels) {
      const change = round((month?.[category]?.[subcategory] ?? 0) - (last[category]?.[subcategory] ?? 0));
      if (change !== 0) moves.push({ category, subcategory, change });
    }
  }
  return moves.sort((a, b) => Math.abs(b.change) - Math.abs(a.change)).slice(0, 3);
}

function monthContext(ledger: Ledger, month: string) {
  const before = [...ledger.keys()].filter((m) => m < month).sort();
  const lastMonth = before.at(-1) ?? null;
  const averageOver = before.slice(-3);
  const lastYearMonth = ledger.has(yearBefore(month)) ? yearBefore(month) : null;
  return {
    lastMonth, averageOver, lastYearMonth,
    t: ledger.get(month), last: lastMonth ? ledger.get(lastMonth) : undefined,
    prior: averageOver.map((m) => ledger.get(m)), yearAgo: lastYearMonth ? ledger.get(lastYearMonth) : undefined,
  };
}

const budgetOf = (budgets: readonly Budget[], category: string, subcategory: string | null) =>
  budgets.find((b) => b.category === category && b.subcategory === subcategory)?.amount ?? null;

/** One label's line for a month, also when it has no budget of its own (the line under a label answer). */
export function labelLine(ledger: Ledger, budgets: readonly Budget[], month: string, category: string, label: string): Line {
  const c = monthContext(ledger, month);
  return line(category, label, budgetOf(budgets, category, label), (x) => x?.[category]?.[label] ?? 0, c.t, c.last, c.prior, c.yearAgo);
}

/** Every comparison for one closed month, computed from the workbook ledger and the budgets in force then. */
export function compareMonth(ledger: Ledger, budgets: readonly Budget[], month: string): MonthInsights {
  const { lastMonth, averageOver, lastYearMonth, t, last, prior, yearAgo } = monthContext(ledger, month);
  const own = (category: string, subcategory: string | null) => budgetOf(budgets, category, subcategory);

  const blocks = CATEGORIES.map((category) =>
    line(category, null, own(category, null), (x) => sum(x?.[category]), t, last, prior, yearAgo));

  const labelKeys = budgets.filter((b) => b.subcategory !== null && kindOf(b.category) !== "income")
    .map((b) => [b.category, b.subcategory!] as const);
  const incomeLabels = new Set([t, last, ...prior].flatMap((x) => Object.keys(x?.[INCOME] ?? {})));
  const labels = [...labelKeys, ...[...incomeLabels].sort().map((l) => [INCOME, l] as const)].map(([category, label]) =>
    line(category, label, own(category, label), (x) => x?.[category]?.[label] ?? 0, t, last, prior, yearAgo));

  const expenseBlocks = CATEGORIES.filter((c) => kindOf(c) === "expense");
  return { month, lastMonth, averageOver, lastYearMonth, blocks, labels, moves: topMoves(t, last, expenseBlocks), incomeMoves: topMoves(t, last, [INCOME]) };
}

/** Months of [from, to] closed now whose month a year earlier the ledger also has (spec v7 B: same period last year). */
export function samePeriodLastYear(ledger: Ledger, from: string, to: string, today: string, pick: (t: Totals) => number):
  { months: string[]; now: number; before: number; change: number; pct: number | null } | null {
  const current = today.slice(0, 7);
  const months: string[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  for (let key = from.slice(0, 7); key <= to.slice(0, 7); key = `${y}-${String(m).padStart(2, "0")}`) {
    if (key < current && ledger.has(key) && ledger.has(yearBefore(key))) months.push(key);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  if (months.length === 0) return null;
  const now = round(months.reduce((s, k) => s + pick(ledger.get(k)!), 0));
  const before = round(months.reduce((s, k) => s + pick(ledger.get(yearBefore(k))!), 0));
  return { months, now, before, change: round(now - before), pct: before ? Math.round(((now - before) / before) * 100) : null };
}

export interface YearLine { category: string; now: number; before: number; change: number; pct: number | null }

export interface YearInsights {
  year: number;
  /** The months compared: closed in `year` and present a year earlier. */
  months: string[];
  /** Expense blocks in sheet order, then income and savings. */
  blocks: YearLine[];
  expenses: YearLine;
  balance: YearLine;
  moves: Move[];
}

/** Year vs the year before over the same closed months (spec v7 C); null when no month can be compared. */
export function compareYears(ledger: Ledger, year: number, today: string): YearInsights | null {
  const period = samePeriodLastYear(ledger, `${year}-01-01`, `${year}-12-31`, today, () => 0);
  if (!period) return null;
  const { months } = period;
  const add = (keys: string[]): Totals => {
    const out: Totals = {};
    for (const k of keys) for (const [c, labels] of Object.entries(ledger.get(k) ?? {})) {
      const into = (out[c] ??= {});
      for (const [l, v] of Object.entries(labels)) into[l] = round((into[l] ?? 0) + v);
    }
    return out;
  };
  const now = add(months);
  const before = add(months.map(yearBefore));
  const yl = (category: string, a: number, b: number): YearLine => ({ category, now: a, before: b, change: round(a - b), pct: b ? Math.round(((a - b) / b) * 100) : null });
  const expenseBlocks = CATEGORIES.filter((c) => kindOf(c) === "expense");
  const blocks = [...expenseBlocks, INCOME, SAVINGS].map((c) => yl(c, sum(now[c]), sum(before[c]))).filter((b) => b.now !== 0 || b.before !== 0);
  const exp = (t: Totals) => round(expenseBlocks.reduce((s, c) => s + sum(t[c]), 0));
  const bal = (t: Totals) => round(sum(t[INCOME]) - sum(t[SAVINGS]) - exp(t));
  return { year, months, blocks, expenses: yl("הוצאות", exp(now), exp(before)), balance: yl("מאזן", bal(now), bal(before)), moves: topMoves(now, before, expenseBlocks) };
}
