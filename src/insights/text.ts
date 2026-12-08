import { monthName } from "../month/reminder.js";
import type { Line, MonthInsights, Move } from "./compare.js";

/** Fixed Hebrew wording for budget insights (spec v7 B4): every number comes from compare.ts, no model call. */

export const money = (n: number) => `${n.toLocaleString("he-IL", { maximumFractionDigits: 2 })} ₪`;
const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${money(Math.abs(n))}`;

/** "נשאר 420 ₪" / "חריגה של 250 ₪"; for savings "חסר 300 ₪ ליעד" / "מעל היעד ב-100 ₪". */
export function budgetStatus(l: Line): string | null {
  if (l.budget === null || l.diff === null) return null;
  if (l.kind === "savings") return l.diff < 0 ? `חסר ${money(-l.diff)} ליעד` : l.diff > 0 ? `מעל היעד ב-${money(l.diff)}` : "בדיוק ביעד";
  return l.diff > 0 ? `חריגה של ${money(l.diff)}` : `נשאר ${money(-l.diff)}`;
}

function trend(l: Line): string {
  return [l.vsLast !== null && `לעומת חודש קודם ${signed(l.vsLast)}`, l.vsAverage !== null && `לעומת הממוצע ${signed(l.vsAverage)}`]
    .filter(Boolean).join(" · ");
}

function budgetPart(l: Line): string {
  const status = budgetStatus(l);
  if (!status) return "";
  return ` מתוך ${l.kind === "savings" ? "יעד " : ""}${money(l.budget!)} · ${status}${l.kind === "expense" && l.pct !== null ? ` (${l.pct}%)` : ""}`;
}

const moveText = (m: Move) => `${m.subcategory} ${signed(m.change)}`;

function header(i: MonthInsights, title: string): string {
  if (!i.lastMonth) return `${title} · ${monthName(i.month)} (אין חודש קודם להשוואה)`;
  const avg = i.averageOver.length === 3 ? "ממוצע 3 חודשים" : `ממוצע של ${i.averageOver.length === 1 ? "חודש אחד" : `${i.averageOver.length} חודשים`}`;
  return `${title} · ${monthName(i.month)} (לעומת ${monthName(i.lastMonth)} ו${avg})`;
}

/** The full report for "תקציב": every block with money or a budget, its label budgets, savings, income and the moves. */
export function fullReport(i: MonthInsights): string {
  const out = [header(i, "תקציב"), "הוצאות:"];
  for (const b of i.blocks.filter((x) => x.kind === "expense" && (x.actual !== 0 || x.budget !== null))) {
    const t = trend(b);
    out.push(`• ${b.category}: ${money(b.actual)}${budgetPart(b)}${t ? `\n  ${t}` : ""}`);
    for (const l of i.labels.filter((x) => x.category === b.category && x.kind === "expense")) out.push(`  ↳ ${l.subcategory}: ${money(l.actual)}${budgetPart(l)}`);
  }
  const savings = i.blocks.find((x) => x.kind === "savings");
  if (savings && (savings.actual !== 0 || savings.budget !== null)) {
    const t = trend(savings);
    out.push(`חסכונות: ${money(savings.actual)}${budgetPart(savings)}${t ? ` · ${t}` : ""}`);
  }
  const income = i.blocks.find((x) => x.kind === "income");
  if (income && income.actual !== 0) {
    const t = trend(income);
    out.push(`הכנסות: ${money(income.actual)}${t ? ` · ${t}` : ""}`);
    if (i.incomeMoves.length) out.push(`• ${i.incomeMoves.map(moveText).join(", ")}`);
  }
  if (i.moves.length) out.push(`השינויים הגדולים בהוצאות: ${i.moves.map(moveText).join(", ")}`);
  return out.join("\n");
}

/** One line under an answer about one closed month: budget or target status, or the income trend. */
export function answerLine(l: Line): string | null {
  if (l.kind === "income") return trend(l) || null;
  const status = budgetStatus(l);
  return status ? `${l.kind === "savings" ? "יעד" : "תקציב"} ${money(l.budget!)} · ${status}` : null;
}

/** Sent once after ✓ on a month: blocks over budget, savings under target, income trend and the biggest moves. */
export function approvalSummary(i: MonthInsights): string {
  const out = [header(i, "סיכום")];
  const budgeted = i.blocks.filter((b) => b.kind === "expense" && b.budget !== null);
  const over = [...budgeted, ...i.labels.filter((l) => l.kind === "expense")].filter((b) => (b.diff ?? 0) > 0);
  if (budgeted.length) out.push(over.length ? `חריגות: ${over.map((b) => `${b.subcategory ?? b.category} ${signed(b.diff!)} (${b.pct}%)`).join(", ")}` : "אין חריגות מהתקציב ✓");
  const savings = i.blocks.find((x) => x.kind === "savings");
  if (savings && savings.diff !== null && savings.diff < 0) out.push(`חסכונות: ${budgetStatus(savings)}`);
  const income = i.blocks.find((x) => x.kind === "income");
  if (income && income.actual !== 0) out.push(`הכנסות: ${money(income.actual)}${trend(income) ? ` · ${trend(income)}` : ""}`);
  if (i.moves.length) out.push(`השינויים הגדולים: ${i.moves.map(moveText).join(", ")}`);
  return out.join("\n");
}
