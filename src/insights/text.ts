import { monthName } from "../month/reminder.js";
import { INCOME, SAVINGS } from "../chat/ledger.js";
import type { Kind, Line, MonthInsights, Move, YearInsights, YearLine } from "./compare.js";
import { arrow, mark, monthRange, percentChange, shekels, signedPercent, signedShekels } from "./style.js";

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


const moveText = (m: Move) => `${m.subcategory} ${signed(m.change)}`;

function header(i: MonthInsights, title: string): string {
  if (!i.lastMonth) return `${title} · ${monthName(i.month)} (אין חודש קודם להשוואה)`;
  const avg = i.averageOver.length === 3 ? "ממוצע 3 חודשים" : `ממוצע של ${i.averageOver.length === 1 ? "חודש אחד" : `${i.averageOver.length} חודשים`}`;
  return `${title} · ${monthName(i.month)} (לעומת ${monthName(i.lastMonth)} ו${avg})`;
}

/** Budget or target status in the v7c style: "🔴 חריגה 900 ₪", "🟢 נשאר 200 ₪", "🟠 חסר 300 ₪ ליעד". */
export function budgetBadge(l: Line): string | null {
  if (l.budget === null || l.diff === null) return null;
  const d = Math.round(l.diff);
  if (l.kind === "savings") return `🟠 ${d < 0 ? `חסר ${shekels(-d)} ליעד` : d > 0 ? `מעל היעד ב-${shekels(d)}` : "בדיוק ביעד"}`;
  return d > 0 ? `🔴 חריגה ${shekels(d)}` : `🟢 נשאר ${shekels(-d)}`;
}

/** "🔴 +9% מהממוצע" for a total, or "" when there is no average to compare to. */
function vsAverageBadge(kind: Kind, actual: number, average: number | null): string {
  if (average === null) return "";
  const p = percentChange(actual, average);
  return p === null ? "" : ` ${[mark(kind, actual - average), `${signedPercent(p)} מהממוצע`].filter(Boolean).join(" ")}`;
}

const totalOf = (lines: Line[]) => lines.reduce((s, l) => s + l.actual, 0);
/** The average of a set of lines, or null when none has one. */
const averageOf = (lines: Line[]) => (lines.some((l) => l.average !== null) ? lines.reduce((s, l) => s + (l.average ?? 0), 0) : null);
const averageName = (i: MonthInsights) =>
  i.averageOver.length === 0 ? "אין חודשים קודמים להשוואה"
    : `השוואה לממוצע ${monthRange(i.averageOver[0]!, i.averageOver.at(-1)!)}`;

/** The headline for "תקציב" (spec v7c R1, R3): totals, what rose and fell most vs the average, budget status. */
export function headlineReport(i: MonthInsights): string {
  const expenses = i.blocks.filter((b) => b.kind === "expense");
  const income = i.blocks.find((b) => b.kind === "income");
  const savings = i.blocks.find((b) => b.kind === "savings");
  const spent = totalOf(expenses), inc = income?.actual ?? 0, saved = savings?.actual ?? 0;
  const out = [`📊 תקציב · ${monthName(i.month)}`, `(${averageName(i)})`];
  out.push(`הוצאות: ${shekels(spent)}${vsAverageBadge("expense", spent, averageOf(expenses))}`);
  if (income && inc !== 0) out.push(`הכנסות: ${shekels(inc)}${vsAverageBadge("income", inc, income.average)}`);
  if (savings && (saved !== 0 || savings.budget !== null)) {
    const target = budgetBadge(savings);
    out.push(`חסכונות: ${shekels(saved)} ${target ? `· יעד ${shekels(savings.budget!)} ${target}` : "🟠"}`);
  }
  const balance = inc - saved - spent;
  out.push(`מאזן: ${signedShekels(balance)} ${balance < 0 ? "🔴" : "🟢"}`);

  const moved = expenses.filter((b) => b.vsAverage !== null && Math.round(b.vsAverage) !== 0);
  const up = moved.filter((b) => b.vsAverage! > 0).sort((a, b) => b.vsAverage! - a.vsAverage!).slice(0, 3);
  const down = moved.filter((b) => b.vsAverage! < 0).sort((a, b) => a.vsAverage! - b.vsAverage!).slice(0, 2);
  const row = (b: Line) => `• ${b.category} ${shekels(b.actual)} (${arrow(b.vsAverage!)})`;
  if (up.length) out.push("", "🔺 עלו הכי הרבה:", ...up.map(row));
  if (down.length) out.push(...(up.length ? [] : [""]), "🔻 ירדו:", ...down.map(row));

  const budgeted = [...i.blocks, ...i.labels].filter((l) => l.kind !== "income" && l.budget !== null && !(l === savings));
  const order = (l: Line) => (l.kind === "expense" && (l.diff ?? 0) > 0 ? 0 : 1);
  if (budgeted.length) {
    out.push("", "🎯 תקציב:");
    for (const l of [...budgeted].sort((a, b) => order(a) - order(b))) out.push(`• ${l.subcategory ?? l.category} ${shekels(l.actual)} / ${shekels(l.budget!)} ${budgetBadge(l)}`);
  }
  return out.join("\n");
}

/** 📋 details (spec v7c R2): one line per block vs the average, last month and last year; labels, income, moves. */
export function detailsReport(i: MonthInsights): string {
  const out = [`📋 ${monthName(i.month)} · לפי בלוקים`];
  const vs = (l: Line) => [
    l.vsAverage !== null && `ממוצע ${arrow(l.vsAverage)}`,
    l.vsLast !== null && `חודש קודם ${arrow(l.vsLast)}`,
    l.vsLastYear !== null && `אשתקד ${arrow(l.vsLastYear)}`,
  ].filter(Boolean).join(" · ");
  const labelsOf = (category: string) => i.labels.filter((x) => x.category === category && x.kind !== "income");
  const shown = (b: Line) => b.actual !== 0 || b.budget !== null || labelsOf(b.category).length > 0;
  const block = (b: Line, icon: string) => {
    // The savings line already starts with 🟠, so its target badge drops its own.
    const badge = icon === "🟠" ? budgetBadge(b)?.replace(/^🟠 /, "") : budgetBadge(b);
    const t = vs(b);
    out.push(`${icon} ${b.category} ${shekels(b.actual)}${badge ? ` · ${b.kind === "savings" ? "יעד" : "תקציב"} ${shekels(b.budget!)} ${badge}` : ""}${t ? `\n   ${t}` : ""}`);
    for (const l of labelsOf(b.category)) out.push(`   ↳ ${l.subcategory} ${shekels(l.actual)}${budgetBadge(l) ? ` / ${shekels(l.budget!)} ${budgetBadge(l)}` : ""}`);
  };
  for (const b of i.blocks.filter((x) => x.kind === "expense" && shown(x))) block(b, "•");
  const savings = i.blocks.find((x) => x.kind === "savings");
  if (savings && shown(savings)) block(savings, "🟠");
  const income = i.blocks.find((x) => x.kind === "income");
  if (income && income.actual !== 0) {
    block(income, "💰");
    if (i.incomeMoves.length) out.push(`   מול חודש קודם: ${i.incomeMoves.map((m) => `${m.subcategory} ${arrow(m.change)}`).join(", ")}`);
  }
  if (i.moves.length) out.push("", `השורות שזזו הכי הרבה מול חודש קודם: ${i.moves.map((m) => `${m.subcategory} ${arrow(m.change)}`).join(", ")}`);
  return out.join("\n");
}

/** One line under an answer about one closed month (spec v7c R5): vs the average first, then last year and the budget. */
export function answerLine(l: Line): string | null {
  // Savings answers already carry 🟠 in their head and target badge.
  const withMark = (change: number) => [arrow(change), l.kind === "savings" ? "" : mark(l.kind, change)].filter(Boolean).join(" ");
  const badge = budgetBadge(l);
  const parts = [
    l.vsAverage !== null && `מול הממוצע ${withMark(l.vsAverage)}`,
    l.kind === "income" && l.vsLast !== null && `מול חודש קודם ${arrow(l.vsLast)}`,
    l.vsLastYear !== null && `מול אשתקד ${arrow(l.vsLastYear)}`,
    badge && `${l.kind === "savings" ? "יעד" : "תקציב"} ${shekels(l.budget!)} ${badge}`,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

const range = (months: string[]) => (months.length === 1 ? monthName(months[0]!) : `${monthName(months[0]!)} עד ${monthName(months.at(-1)!)}`);
const pctText = (pct: number | null) => (pct === null ? "" : ` (${pct > 0 ? "+" : pct < 0 ? "−" : ""}${Math.abs(pct)}%)`);

/** Under an answer for a longer period: vs the same months a year earlier, naming the months compared. */
export function periodLine(r: { months: string[]; change: number; pct: number | null }): string {
  const year = Number(r.months[0]!.slice(0, 4)) - 1;
  return `מול אותה תקופה ב-${year}: ${arrow(r.change)}${r.pct === null ? "" : ` (${signedPercent(r.pct)})`} · ${monthRange(r.months[0]!, r.months.at(-1)!)}`;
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
