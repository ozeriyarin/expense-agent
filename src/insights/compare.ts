import { CATEGORIES } from "../categorize/taxonomy.js";
import { INCOME, SAVINGS, sum, type Ledger, type Totals } from "../chat/ledger.js";
import type { Budget } from "../db/budgets.js";

/** expense: under budget is good; savings: the budget is a target, more is good; income: no budget (spec v7). */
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
}

export interface Move { category: string; subcategory: string; change: number }

export interface MonthInsights {
  month: string;
  /** The closed month before `month` the ledger has, or null. */
  lastMonth: string | null;
  /** The up-to-3 closed months the average is taken over, oldest first. */
  averageOver: string[];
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

/** Starting budgets (spec v7 B6): each expense block's and the savings block's average over the last 3 closed months, to tens. */
export function averageBudgets(ledger: Ledger, today: string): { months: string[]; budgets: Array<{ category: string; amount: number }> } {
  const months = closedMonths(ledger, today).slice(-3);
  const budgets = months.length === 0 ? [] : CATEGORIES.filter((c) => kindOf(c) !== "income")
    .map((category) => ({ category, amount: Math.round(months.reduce((s, m) => s + sum(ledger.get(m)?.[category]), 0) / months.length / 10) * 10 }))
    .filter((b) => b.amount > 0);
  return { months, budgets };
}

function line(category: string, subcategory: string | null, budget: number | null, pick: (t: Totals | undefined) => number,
  month: Totals | undefined, last: Totals | undefined, prior: Array<Totals | undefined>): Line {
  const kind = kindOf(category);
  const actual = pick(month);
  const b = kind === "income" ? null : budget;
  const lastValue = last ? pick(last) : null;
  const average = prior.length ? round(prior.reduce((s, t) => s + pick(t), 0) / prior.length) : null;
  return {
    category, subcategory, kind, actual, budget: b,
    diff: b === null ? null : round(actual - b),
    pct: b ? Math.round((actual / b) * 100) : null,
    last: lastValue, vsLast: lastValue === null ? null : round(actual - lastValue),
    average, vsAverage: average === null ? null : round(actual - average),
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

/** Every comparison for one closed month, computed from the workbook ledger and the budgets in force then. */
export function compareMonth(ledger: Ledger, budgets: readonly Budget[], month: string): MonthInsights {
  const before = [...ledger.keys()].filter((m) => m < month).sort();
  const lastMonth = before.at(-1) ?? null;
  const averageOver = before.slice(-3);
  const t = ledger.get(month);
  const last = lastMonth ? ledger.get(lastMonth) : undefined;
  const prior = averageOver.map((m) => ledger.get(m));
  const budgetOf = (category: string, subcategory: string | null) =>
    budgets.find((b) => b.category === category && b.subcategory === subcategory)?.amount ?? null;

  const blocks = CATEGORIES.map((category) =>
    line(category, null, budgetOf(category, null), (x) => sum(x?.[category]), t, last, prior));

  const labelKeys = budgets.filter((b) => b.subcategory !== null && kindOf(b.category) !== "income")
    .map((b) => [b.category, b.subcategory!] as const);
  const incomeLabels = new Set([t, last, ...prior].flatMap((x) => Object.keys(x?.[INCOME] ?? {})));
  const labels = [...labelKeys, ...[...incomeLabels].sort().map((l) => [INCOME, l] as const)].map(([category, label]) =>
    line(category, label, budgetOf(category, label), (x) => x?.[category]?.[label] ?? 0, t, last, prior));

  const expenseBlocks = CATEGORIES.filter((c) => kindOf(c) === "expense");
  return { month, lastMonth, averageOver, blocks, labels, moves: topMoves(t, last, expenseBlocks), incomeMoves: topMoves(t, last, [INCOME]) };
}
