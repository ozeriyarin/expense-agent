import { monthName } from "../month/reminder.js";
import { INCOME, SAVINGS } from "../chat/ledger.js";
import type { Line, MonthInsights, Move, YearInsights, YearLine } from "./compare.js";

/** Fixed Hebrew wording for budget insights (spec v7 B4): every number comes from compare.ts, no model call. */

export const money = (n: number) => `${n.toLocaleString("he-IL", { maximumFractionDigits: 2 })} ₪`;
const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${money(Math.abs(n))}`;

/** "נשאר 420 ₪" / "חריגה של 250 ₪"; for savings "חסר 300 ₪ ליעד" / "מעל היעד ב-100 ₪". */
export function budgetStatus(l: Line): string | null {
  if (l.budget === null || l.diff === null) return null;
  if (l.kind === "savings") return l.diff < 0 ? `חסר ${money(-l.diff)} ליעד` : l.diff > 0 ? `מעל היעד ב-${money(l.diff)}` : "בדיוק ביעד";
  return l.diff > 0 ? `חריגה של ${money(l.diff)}` : `נשאר ${money(-l.diff)}`;
}

const yearPart = (l: Line) => (l.vsLastYear !== null ? `לעומת אותו חודש אשתקד ${signed(l.vsLastYear)}` : "");

function trend(l: Line): string {
  return [l.vsLast !== null && `לעומת חודש קודם ${signed(l.vsLast)}`, l.vsAverage !== null && `לעומת הממוצע ${signed(l.vsAverage)}`, yearPart(l)]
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
  const labelsOf = (category: string) => i.labels.filter((x) => x.category === category && x.kind !== "income");
  const shown = (b: Line) => b.actual !== 0 || b.budget !== null || labelsOf(b.category).length > 0;
  const labelRows = (category: string) => labelsOf(category).forEach((l) => out.push(`  ↳ ${l.subcategory}: ${money(l.actual)}${budgetPart(l)}`));
  for (const b of i.blocks.filter((x) => x.kind === "expense" && shown(x))) {
    const t = trend(b);
    out.push(`• ${b.category}: ${money(b.actual)}${budgetPart(b)}${t ? `\n  ${t}` : ""}`);
    labelRows(b.category);
  }
  const savings = i.blocks.find((x) => x.kind === "savings");
  if (savings && shown(savings)) {
    const t = trend(savings);
    out.push(`חסכונות: ${money(savings.actual)}${budgetPart(savings)}${t ? ` · ${t}` : ""}`);
    labelRows(savings.category);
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
  const parts = [status && `${l.kind === "savings" ? "יעד" : "תקציב"} ${money(l.budget!)} · ${status}`, yearPart(l)].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

const range = (months: string[]) => (months.length === 1 ? monthName(months[0]!) : `${monthName(months[0]!)} עד ${monthName(months.at(-1)!)}`);
const pctText = (pct: number | null) => (pct === null ? "" : ` (${pct > 0 ? "+" : pct < 0 ? "−" : ""}${Math.abs(pct)}%)`);

/** Under an answer for a longer period: vs the same months a year earlier, naming the months compared. */
export function periodLine(r: { months: string[]; change: number; pct: number | null }): string {
  const year = Number(r.months[0]!.slice(0, 4)) - 1;
  return `לעומת אותה תקופה ב-${year}: ${signed(r.change)}${pctText(r.pct)} (${range(r.months)})`;
}

/** "השוואה שנתית": every block this year vs last year over the same closed months. */
export function yearReport(y: YearInsights): string {
  const row = (l: YearLine) => `${money(l.now)} מול ${money(l.before)} · ${signed(l.change)}${pctText(l.pct)}`;
  const out = [`השוואה שנתית · ${y.year} מול ${y.year - 1} (${range(y.months).replace(/ \d{4}/g, "")})`, "הוצאות:"];
  for (const b of y.blocks.filter((x) => x.category !== INCOME && x.category !== SAVINGS)) out.push(`• ${b.category}: ${row(b)}`);
  out.push(`סה"כ הוצאות: ${row(y.expenses)}`);
  const inc = y.blocks.find((x) => x.category === INCOME);
  const sav = y.blocks.find((x) => x.category === SAVINGS);
  if (inc) out.push(`הכנסות: ${row(inc)}`);
  if (sav) out.push(`חסכונות: ${row(sav)}`);
  out.push(`מאזן: ${row(y.balance)}`);
  if (y.moves.length) out.push(`השינויים הגדולים: ${y.moves.map(moveText).join(", ")}`);
  return out.join("\n");
}

/** Sent once after ✓ on a month: blocks over budget, savings under target, income trend and the biggest moves. */
export function approvalSummary(i: MonthInsights): string {
  const out = [header(i, "סיכום")];
  const budgeted = [...i.blocks, ...i.labels].filter((b) => b.kind === "expense" && b.budget !== null);
  const over = budgeted.filter((b) => (b.diff ?? 0) > 0);
  if (budgeted.length) out.push(over.length ? `חריגות: ${over.map((b) => `${b.subcategory ?? b.category} ${signed(b.diff!)} (${b.pct}%)`).join(", ")}` : "אין חריגות מהתקציב ✓");
  const short = [...i.blocks, ...i.labels].filter((b) => b.kind === "savings" && b.diff !== null && b.diff < 0);
  if (short.length) out.push(`חסכונות: ${short.map((b) => `${b.subcategory ? `${b.subcategory}: ` : ""}${budgetStatus(b)}`).join(", ")}`);
  const income = i.blocks.find((x) => x.kind === "income");
  if (income && income.actual !== 0) out.push(`הכנסות: ${money(income.actual)}${trend(income) ? ` · ${trend(income)}` : ""}`);
  if (i.moves.length) out.push(`השינויים הגדולים: ${i.moves.map(moveText).join(", ")}`);
  return out.join("\n");
}
