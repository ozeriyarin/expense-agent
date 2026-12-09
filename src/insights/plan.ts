import type { Budget } from "../db/budgets.js";
import { INCOME, SAVINGS } from "../chat/ledger.js";
import { shekels } from "./style.js";

// "Left to plan" (spec v7d D2): expected income minus the savings target minus the expense budgets.

export interface Plan {
  /** The expected monthly income, or null when none is set. */
  income: number | null;
  savings: number;
  expenses: number;
  /** income − savings − expenses, or null without an expected income. */
  left: number | null;
}

/** A block budget counts once; a label budget counts only when its block has none. Income labels never count. */
export function planOf(budgets: Budget[]): Plan {
  const blocks = new Map<string, number>();
  const labels = new Map<string, number>();
  for (const b of budgets) {
    if (b.subcategory === null) blocks.set(b.category, (blocks.get(b.category) ?? 0) + b.amount);
    else labels.set(b.category, (labels.get(b.category) ?? 0) + b.amount);
  }
  const totalOf = (category: string) => blocks.get(category) ?? labels.get(category) ?? 0;
  const income = blocks.get(INCOME) ?? null;
  const savings = totalOf(SAVINGS);
  const categories = new Set([...blocks.keys(), ...labels.keys()].filter((c) => c !== INCOME && c !== SAVINGS));
  const expenses = [...categories].reduce((s, c) => s + totalOf(c), 0);
  return { income, savings, expenses, left: income === null ? null : income - savings - expenses };
}

/** "💰 נשאר לחלוקה: 5,000 ₪", "🔴 חסר לחלוקה: 1,200 ₪", or how to set the expected income. */
export function leftLine(p: Plan): string {
  if (p.left === null) return "כדי לראות כמה נשאר לחלוקה, קבע הכנסה צפויה, למשל \"הכנסה צפויה 26000\".";
  const r = Math.round(p.left);
  return r < 0 ? `🔴 חסר לחלוקה: ${shekels(-r)}` : `💰 נשאר לחלוקה: ${shekels(r)}`;
}

/** The sum behind it: "הכנסה צפויה 26,000 ₪ − חיסכון 2,000 ₪ − הוצאות 19,000 ₪". */
export function planSum(p: Plan): string {
  return `הכנסה צפויה ${p.income === null ? "לא נקבעה" : shekels(p.income)} − חיסכון ${shekels(p.savings)} − הוצאות ${shekels(p.expenses)}`;
}
