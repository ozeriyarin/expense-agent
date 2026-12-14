// The JSON the page reads; mirrors src/app/api.ts (kept apart so the page builds with the DOM library only).

export type Source = "sheet" | "db" | "missing";
export interface YearMonth { month: string; source: Source; income: number | null; savings: number | null; expenses: number | null; balance: number | null }
export interface YearView { year: number; months: YearMonth[]; blocks: Array<{ category: string; labels: string[] }> }

export interface BudgetLine {
  category: string;
  subcategory: string | null;
  kind: "expense" | "savings" | "income";
  actual: number;
  budget: number | null;
}
export interface MonthView {
  month: string;
  source: Source;
  blocks: Array<{ category: string; total: number; labels: Array<{ label: string; total: number }> }>;
  budget: { has: boolean; blocks: BudgetLine[]; labels: BudgetLine[] };
}

export interface Charge { date: string | null; merchant: string | null; amount: number }
export interface MonthDetail {
  month: string;
  category: string;
  labels: Array<{ label: string; charges: Charge[]; from: "rows" | "sheet"; total: number; sheetTotal: number | null }>;
  total: number;
  closed: boolean;
}

export interface TrendView { year: number; category: string; label: string | null; points: Array<{ month: string; value: number | null; lastYear: number | null }> }
