import type { WorkSheet } from "xlsx";
import { BLOCKS, FREE, normLabel, type SheetSnapshot } from "../export/month-sheet.js";
import { sheetValue } from "../gate/index.js";
import type { Transaction } from "../parsers/types.js";

/** One owner-confirmed row: what the eval scores against. Private; lives in EXPENSE_DATA_DIR/eval. */
export interface TruthRow {
  month: string;
  date: string;
  merchant: string;
  amount: number;
  kind: string;
  source: string;
  category: string;
  subcategory: string;
}

export interface SheetLine {
  category: string;
  subcategory: string;
  /** The owner's formula components (=a+b-c), or the plain value. */
  components: number[];
}

export const HEBREW_MONTHS = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];

export function sheetNameOf(month: string): string {
  const name = HEBREW_MONTHS[Number(month.slice(5, 7)) - 1];
  if (!name) throw new Error(`bad month ${month}`);
  return name;
}

const NUMBER = /^[+-]?\d+(?:\.\d+)?$/;

/** Splits "a+b-c" into numbers; null when the formula holds anything else (cell refs, functions). */
export function formulaComponents(formula: string): number[] | null {
  const terms = formula.replace(/^=/, "").replace(/\s/g, "").split(/(?=[+-])/).filter((t) => t !== "");
  if (terms.length === 0 || !terms.every((t) => NUMBER.test(t))) return null;
  return terms.map(Number);
}

/** Reads every used line of one month sheet: label plus formula components. Unreadable formulas are counted, not guessed. */
export function sheetLines(ws: WorkSheet): { lines: SheetLine[]; unreadable: number } {
  const lines: SheetLine[] = [];
  let unreadable = 0;
  for (const block of BLOCKS) {
    for (let row = block.first; row <= block.last; row += 1) {
      const label = String(ws[`${block.labelCol}${row}`]?.v ?? "").trim();
      const cell = ws[`${block.valueCol}${row}`];
      if (!label || FREE.test(label) || !cell || !cell.v) continue;
      const components = cell.f ? formulaComponents(String(cell.f)) : typeof cell.v === "number" ? [cell.v] : null;
      if (components) lines.push({ category: block.category, subcategory: label, components });
      else unreadable += 1;
    }
  }
  return { lines, unreadable };
}

/** Label and value per cell, the shape the taxonomy reader takes. */
export function snapshotOf(ws: WorkSheet): SheetSnapshot {
  const snap: SheetSnapshot = {};
  for (const [ref, cell] of Object.entries(ws)) {
    if (ref.startsWith("!")) continue;
    const v = (cell as { v?: unknown }).v;
    snap[ref] = typeof v === "number" ? { value: v } : { label: v === undefined || v === null ? null : String(v) };
  }
  return snap;
}

export interface TruthReport<T extends Transaction = Transaction> {
  truth: TruthRow[];
  /** Which row each truth row came from, with its sheet line (spec v13 L1 writes labels by row). */
  matched: Array<{ row: T; category: string; subcategory: string }>;
  components: number;
  /** Components whose amount fits rows of different merchants: skipped, never guessed. */
  ambiguous: number;
  /** Components no row of the month explains (owner-typed sums, cash, rows outside the exports). */
  unmatched: number;
}

const close = (a: number, b: number) => Math.abs(a - b) < 0.005;

/** Matches each formula component to one same-value transaction, only when unambiguous, until nothing changes. */
export function matchTruth<T extends Transaction>(month: string, rows: readonly T[], lines: readonly SheetLine[]): TruthReport<T> {
  const comps = lines.flatMap((line) => line.components.map((value) => ({ line, value })));
  const used = new Set<T>();
  const done = new Set<number>();
  const truth: TruthRow[] = [];
  const matched: TruthReport<T>["matched"] = [];
  let progress = true;
  while (progress) {
    progress = false;
    comps.forEach((c, i) => {
      if (done.has(i)) return;
      let cands = rows.filter((t) => !used.has(t) && close(sheetValue(t, c.line.category), c.value));
      if (new Set(cands.map((t) => normLabel(t.merchant))).size > 1) {
        // Tie-break: keep only merchants already matched to this same line (the owner files a merchant consistently).
        const onLine = new Set(truth.filter((x) => x.category === c.line.category && x.subcategory === c.line.subcategory).map((x) => normLabel(x.merchant)));
        cands = cands.filter((t) => onLine.has(normLabel(t.merchant)));
      }
      if (cands.length === 0 || new Set(cands.map((t) => normLabel(t.merchant))).size > 1) return;
      const t = [...cands].sort((a, b) => a.date.localeCompare(b.date))[0]!;
      used.add(t);
      done.add(i);
      progress = true;
      truth.push({ month, date: t.date, merchant: t.merchant, amount: t.amount, kind: t.kind, source: t.source, category: c.line.category, subcategory: c.line.subcategory });
      matched.push({ row: t, category: c.line.category, subcategory: c.line.subcategory });
    });
  }
  let ambiguous = 0;
  let unmatched = 0;
  comps.forEach((c, i) => {
    if (done.has(i)) return;
    if (rows.some((t) => !used.has(t) && close(sheetValue(t, c.line.category), c.value))) ambiguous += 1;
    else unmatched += 1;
  });
  truth.sort((a, b) => a.date.localeCompare(b.date) || a.merchant.localeCompare(b.merchant));
  return { truth, matched, components: comps.length, ambiguous, unmatched };
}
