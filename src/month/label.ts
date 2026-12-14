import type { Db } from "../db/client.js";
import { matchTruth, type SheetLine, type TruthReport } from "../eval/truth.js";
import { linesOf, totalsOf, type MonthRow } from "./index.js";

/** Labels for rows the owner's sheet names unambiguously (spec v13 L1); rows already labelled keep theirs. */
export function sheetLabels(month: string, rows: readonly MonthRow[], lines: readonly SheetLine[]): TruthReport<MonthRow> & { labels: Array<{ id: number; category: string; subcategory: string }> } {
  const eligible = rows.filter((r) => !r.excluded && r.amount !== 0 && String(r.source) !== "chat");
  const report = matchTruth(month, eligible, lines);
  const labels = report.matched.filter((m) => m.row.category === null && !m.row.openQuestion).map((m) => ({ id: m.row.id, category: m.category, subcategory: m.subcategory }));
  return { ...report, labels };
}

export async function saveSheetLabels(db: Db, labels: ReadonlyArray<{ id: number; category: string; subcategory: string }>): Promise<void> {
  if (!labels.length) return;
  await db.batch(
    labels.map((l) => ({
      sql: "UPDATE transactions SET category = ?, subcategory = ?, confidence = 1, categorized_by = 'sheet' WHERE id = ? AND category IS NULL",
      args: [l.category, l.subcategory, l.id],
    })),
    "write",
  );
}

export interface SheetDiff { category: string; subcategory: string; sheet: number; db: number }

/** Each sheet line's value vs the DB rows labelled to it, and DB labels the sheet lacks (spec v13 L3); only differences. */
export function sheetCheck(rows: readonly MonthRow[], lines: readonly SheetLine[]): SheetDiff[] {
  const round = (n: number) => Math.round(n * 100) / 100;
  const sheet = new Map<string, number>();
  for (const l of lines) sheet.set(`${l.category}|${l.subcategory}`, (sheet.get(`${l.category}|${l.subcategory}`) ?? 0) + l.components.reduce((s, c) => s + c, 0));
  const dbTotals = new Map<string, number>();
  for (const [category, labels] of Object.entries(totalsOf(linesOf(rows)))) for (const [sub, v] of Object.entries(labels)) dbTotals.set(`${category}|${sub}`, v);
  const diffs: SheetDiff[] = [];
  for (const key of new Set([...sheet.keys(), ...dbTotals.keys()])) {
    const [category = "", subcategory = ""] = key.split("|");
    const s = round(sheet.get(key) ?? 0);
    const d = round(dbTotals.get(key) ?? 0);
    if (Math.abs(s - d) >= 0.005) diffs.push({ category, subcategory, sheet: s, db: d });
  }
  return diffs.sort((a, b) => a.category.localeCompare(b.category) || a.subcategory.localeCompare(b.subcategory));
}
