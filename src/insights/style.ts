import { HEBREW_MONTHS } from "../eval/truth.js";
import { monthName } from "../month/reminder.js";
import type { Kind } from "./compare.js";

// Number style for every insight and answer (spec v7c R4): whole shekels, month names, arrows and kind colors.

/** 8,980 ₪: rounded to whole shekels, never "−0". */
export function shekels(n: number): string {
  const r = Math.round(n);
  return `${(r === 0 ? 0 : r).toLocaleString("he-IL")} ₪`;
}

/** "+900 ₪" / "−1,600 ₪" / "0 ₪". */
export function signedShekels(n: number): string {
  const r = Math.round(n);
  return `${r > 0 ? "+" : r < 0 ? "−" : ""}${shekels(Math.abs(r))}`;
}

/** "🔺 900 ₪" / "🔻 1,600 ₪" / "ללא שינוי". */
export function arrow(change: number): string {
  const r = Math.round(change);
  return r > 0 ? `🔺 ${shekels(r)}` : r < 0 ? `🔻 ${shekels(-r)}` : "ללא שינוי";
}

/** Good or bad by kind: expense up 🔴, down 🟢; income up 🟢, down 🔴; savings always 🟠 (owner 2026-12-08). */
export function mark(kind: Kind, change: number): string {
  if (kind === "savings") return "🟠";
  const r = Math.round(change);
  if (r === 0) return "";
  return (r > 0) === (kind === "income") ? "🟢" : "🔴";
}

/** Whole percent change from `base`, or null when there is no base to compare to. */
export function percentChange(actual: number, base: number): number | null {
  return base === 0 ? null : Math.round(((actual - base) / Math.abs(base)) * 100);
}

/** "+12%" / "−9%" / "0%". */
export const signedPercent = (p: number) => `${p > 0 ? "+" : p < 0 ? "−" : ""}${Math.abs(p)}%`;

export { monthName };

const lastDay = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
const short = (iso: string) => `${Number(iso.slice(8, 10))}.${Number(iso.slice(5, 7))}.${iso.slice(0, 4)}`;

/** Whole months from `first` to `last` (YYYY-MM) in words. */
export const monthRange = (first: string, last: string) => (first === last ? monthName(first) : periodName(`${first}-01`, `${last}-${lastDay(last)}`));

/** A period in words: "נובמבר 2026", "ספטמבר–נובמבר 2026", "2026", "1–8 בדצמבר 2026"; other ranges as dates. */
export function periodName(from: string, to: string): string {
  const fm = from.slice(0, 7), tm = to.slice(0, 7);
  const wholeMonths = from.endsWith("-01") && Number(to.slice(8, 10)) === lastDay(tm);
  if (wholeMonths && fm.slice(5) === "01" && tm.slice(5) === "12" && fm.slice(0, 4) === tm.slice(0, 4)) return fm.slice(0, 4);
  if (wholeMonths && fm === tm) return monthName(fm);
  if (wholeMonths) {
    return fm.slice(0, 4) === tm.slice(0, 4)
      ? `${HEBREW_MONTHS[Number(fm.slice(5)) - 1]}–${monthName(tm)}`
      : `${monthName(fm)}–${monthName(tm)}`;
  }
  if (from === to) return `${Number(from.slice(8, 10))} ב${monthName(fm)}`;
  if (fm === tm) return `${Number(from.slice(8, 10))}–${Number(to.slice(8, 10))} ב${monthName(fm)}`;
  return `${short(from)}–${short(to)}`;
}
