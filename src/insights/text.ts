import { monthName } from "../month/reminder.js";
import { INCOME, SAVINGS } from "../chat/ledger.js";
import type { Kind, Line, MonthInsights, YearInsights, YearLine } from "./compare.js";
import { arrow, mark, monthRange, percentChange, shekels, signedPercent, signedShekels } from "./style.js";
import { leftLine, type Plan } from "./plan.js";

/** Fixed Hebrew wording for budget insights (spec v7 B4): every number comes from compare.ts, no model call. */

/** Budget drafts and proposals keep the amount as typed. */
export const money = (n: number) => `${n.toLocaleString("he-IL", { maximumFractionDigits: 2 })} ₪`;

/** Budget or target status in the v7c style: "🔴 חריגה 900 ₪", "🟢 נשאר 200 ₪", "🟠 חסר 300 ₪ ליעד". */
export function budgetBadge(l: Line): string | null {
  if (l.budget === null || l.diff === null) return null;
  const d = Math.round(l.diff);
  if (l.kind === "savings") return `🟠 ${d < 0 ? `חסר ${shekels(-d)} ליעד` : d > 0 ? `מעל היעד ב-${shekels(d)}` : "בדיוק ביעד"}`;
  if (l.kind === "income") return d < 0 ? `🔴 חסר ${shekels(-d)}` : d > 0 ? `🟢 מעל ב-${shekels(d)}` : "🟢 בדיוק כצפוי";
  return d > 0 ? `🔴 חריגה ${shekels(d)}` : `🟢 נשאר ${shekels(-d)}`;
}

/** What a budget is called by kind: the savings target, the expected income, or a budget. */
const budgetWord = (l: Line) => (l.kind === "savings" ? "יעד" : l.kind === "income" ? "צפוי" : "תקציב");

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

/** The "תקציב" headline (spec v7c R1, R3; v7d D2): totals, top moves vs the average, budgets, left to plan. */
export function headlineReport(i: MonthInsights, title = "תקציב", plan?: Plan): string {
  const expenses = i.blocks.filter((b) => b.kind === "expense");
  const income = i.blocks.find((b) => b.kind === "income");
  const savings = i.blocks.find((b) => b.kind === "savings");
  const spent = totalOf(expenses), inc = income?.actual ?? 0, saved = savings?.actual ?? 0;
  const out = [`📊 ${title} · ${monthName(i.month)}`, `(${averageName(i)})`];
  out.push(`הוצאות: ${shekels(spent)}${vsAverageBadge("expense", spent, averageOf(expenses))}`);
  if (income && (inc !== 0 || income.budget !== null)) {
    // "הכנסות: 31,306 ₪ · צפוי 26,000 ₪ 🟢 מעל ב-5,306 ₪" when an expected income is set (spec v7d D6).
    const expected = budgetBadge(income);
    const vsAverage = vsAverageBadge("income", inc, income.average);
    out.push(`הכנסות: ${shekels(inc)}${expected ? ` · צפוי ${shekels(income.budget!)} ${expected}${vsAverage ? ` ·${vsAverage}` : ""}` : vsAverage}`);
  }
  // Savings always show, 0 ₪ included (spec v7d D3).
  if (savings) {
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
  if (plan) out.push(...(budgeted.length ? [] : [""]), leftLine(plan));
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
    out.push(`${icon} ${b.category} ${shekels(b.actual)}${badge ? ` · ${budgetWord(b)} ${shekels(b.budget!)} ${badge}` : ""}${t ? `\n   ${t}` : ""}`);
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
    badge && `${budgetWord(l)} ${shekels(l.budget!)} ${badge}`,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/** Under an answer for a longer period: vs the same months a year earlier, naming the months compared. */
export function periodLine(r: { months: string[]; change: number; pct: number | null }): string {
  const year = Number(r.months[0]!.slice(0, 4)) - 1;
  return `מול אותה תקופה ב-${year}: ${arrow(r.change)}${r.pct === null ? "" : ` (${signedPercent(r.pct)})`} · ${monthRange(r.months[0]!, r.months.at(-1)!)}`;
}

const kindOfYear = (category: string): Kind => (category === INCOME ? "income" : category === SAVINGS ? "savings" : "expense");
/** "🔴 +6% (🔺 21,000 ₪)" for a year line; savings always 🟠. */
const yearChange = (l: YearLine) => {
  const m = mark(kindOfYear(l.category), l.change);
  return `${m ? `${m} ` : ""}${l.pct === null ? arrow(l.change) : `${signedPercent(l.pct)} (${arrow(l.change)})`}`;
};
const yearMonths = (y: YearInsights) => monthRange(y.months[0]!, y.months.at(-1)!).replace(/ \d{4}/g, "");

/** "השוואה שנתית" headline (spec v7c R6): totals vs last year over the same months, what rose and fell most. */
export function yearReport(y: YearInsights): string {
  const inc = y.blocks.find((x) => x.category === INCOME);
  const sav = y.blocks.find((x) => x.category === SAVINGS);
  const out = [`📊 השוואה שנתית · ${y.year} מול ${y.year - 1}`, `(${yearMonths(y)} בשתי השנים)`];
  out.push(`הוצאות: ${shekels(y.expenses.now)} ${yearChange(y.expenses)}`);
  if (inc) out.push(`הכנסות: ${shekels(inc.now)} ${yearChange(inc)}`);
  if (sav) out.push(`חסכונות: ${shekels(sav.now)} ${yearChange(sav)}`);
  out.push(`מאזן: ${signedShekels(y.balance.now)} ${y.balance.now < 0 ? "🔴" : "🟢"} (ב-${y.year - 1}: ${signedShekels(y.balance.before)})`);
  const expenses = y.blocks.filter((x) => kindOfYear(x.category) === "expense" && Math.round(x.change) !== 0);
  const up = expenses.filter((x) => x.change > 0).sort((a, b) => b.change - a.change).slice(0, 3);
  const down = expenses.filter((x) => x.change < 0).sort((a, b) => a.change - b.change).slice(0, 2);
  const row = (x: YearLine) => `• ${x.category} ${shekels(x.now)} (${arrow(x.change)})`;
  if (up.length) out.push("", "🔺 עלו הכי הרבה:", ...up.map(row));
  if (down.length) out.push(...(up.length ? [] : [""]), "🔻 ירדו:", ...down.map(row));
  return out.join("\n");
}

/** 📋 under the yearly headline: every block this year and last year, then the labels that moved most. */
export function yearDetails(y: YearInsights): string {
  const out = [`📋 ${y.year} מול ${y.year - 1} · לפי בלוקים (${yearMonths(y)})`];
  const icon = (c: string) => (c === INCOME ? "💰" : c === SAVINGS ? "🟠" : "•");
  for (const b of y.blocks) out.push(`${icon(b.category)} ${b.category} ${shekels(b.now)} מול ${shekels(b.before)} · ${yearChange(b).replace(/^🟠 /, "")}`);
  if (y.moves.length) out.push("", `השורות שזזו הכי הרבה: ${y.moves.map((m) => `${m.subcategory} ${arrow(m.change)}`).join(", ")}`);
  return out.join("\n");
}

/** Sent once after ✓ on a month (spec v7c R6): the same headline as "תקציב", titled as the month's summary. */
export function approvalSummary(i: MonthInsights, plan?: Plan): string {
  return `${headlineReport(i, "סיכום", plan)}\n\nלפירוט לפי בלוקים: "תקציב ${monthName(i.month).split(" ")[0]}"`;
}
