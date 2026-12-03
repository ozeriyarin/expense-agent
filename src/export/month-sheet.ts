import type { CellEdit } from "./xlsx-cells.js";

/** The template's 12 blocks: label column, amount column, first and last item row (the row above holds the SUM). */
export interface Block {
  category: string;
  labelCol: string;
  valueCol: string;
  first: number;
  last: number;
}

export const BLOCKS: Block[] = [
  { category: "הכנסות", labelCol: "D", valueCol: "F", first: 15, last: 29 },
  { category: "דיור", labelCol: "H", valueCol: "J", first: 15, last: 29 },
  { category: "תקשורת", labelCol: "L", valueCol: "N", first: 15, last: 29 },
  { category: "ביטוח ובריאות", labelCol: "P", valueCol: "R", first: 15, last: 29 },
  { category: "רכב ותחבורה", labelCol: "T", valueCol: "V", first: 15, last: 29 },
  { category: "חינוך ילדים", labelCol: "X", valueCol: "Z", first: 15, last: 29 },
  { category: "השקעות וחסכונות", labelCol: "D", valueCol: "F", first: 33, last: 47 },
  { category: "לבוש וטיפוח", labelCol: "H", valueCol: "J", first: 33, last: 47 },
  { category: "סופר, מזון ופארם", labelCol: "L", valueCol: "N", first: 33, last: 47 },
  { category: "פנאי ובילויים", labelCol: "P", valueCol: "R", first: 33, last: 47 },
  { category: "מימון ובנקים", labelCol: "T", valueCol: "V", first: 33, last: 47 },
  { category: "אחרות/חריגות", labelCol: "X", valueCol: "Z", first: 33, last: 47 },
];

/** What a month sheet holds now: label and numeric value per cell ref (read with any xlsx reader). */
export type SheetSnapshot = Record<string, { label?: string | null; value?: number | null }>;

export interface Line {
  category: string;
  subcategory: string;
  /** One component per transaction, Yarin's style: =a+b+c, refunds as -x. */
  amounts: number[];
}

export interface Placement {
  category: string;
  subcategory: string;
  row: number;
  how: "existing" | "renamed_like_reference" | "free_slot" | "renamed_unused";
  previousLabel: string | null;
  total: number;
}

export const FREE = /^רשמו (הוצאה|הכנסה|השקעה) בלחיצה$/;

export function normLabel(s: string | null | undefined): string {
  return (s ?? "").toLowerCase().replace(/[\s\-–_'"״׳.]/g, "");
}

export function formulaOf(amounts: number[]): string {
  return amounts
    .map((a, i) => {
      const v = Math.round(a * 100) / 100;
      return i === 0 ? String(v) : v < 0 ? `-${-v}` : `+${v}`;
    })
    .join("");
}

/**
 * Chooses a row for every line of one month (decisions 2026-11-10 and 2026-12-01):
 * 1. a row whose label already matches; 2. the row where the reference month (October) had that label, if that row
 * is unused here; 3. the first free "רשמו ... בלחיצה" or empty slot; 4. the last unused template row of the block.
 * Rows with a value are never touched. Returns the cell edits and a report of every placement and rename.
 */
export function planMonth(sheet: SheetSnapshot, lines: Line[], reference: SheetSnapshot = {}): { edits: CellEdit[]; placements: Placement[] } {
  const edits: CellEdit[] = [];
  const placements: Placement[] = [];

  for (const block of BLOCKS) {
    const mine = lines.filter((l) => l.category === block.category);
    if (mine.length === 0) continue;
    const rows = Array.from({ length: block.last - block.first + 1 }, (_, i) => block.first + i);
    const label = (r: number) => sheet[`${block.labelCol}${r}`]?.label ?? null;
    const used = (r: number) => (sheet[`${block.valueCol}${r}`]?.value ?? 0) !== 0;
    const neededKeys = new Set(mine.map((l) => normLabel(l.subcategory)));
    const taken = new Set<number>();

    const claim = (line: Line, row: number, how: Placement["how"]) => {
      taken.add(row);
      const previous = label(row);
      if (how !== "existing") edits.push({ ref: `${block.labelCol}${row}`, kind: "text", text: line.subcategory });
      const total = Math.round(line.amounts.reduce((s, a) => s + a, 0) * 100) / 100;
      edits.push({ ref: `${block.valueCol}${row}`, kind: "formula", formula: formulaOf(line.amounts), cached: total });
      placements.push({ category: block.category, subcategory: line.subcategory, row, how, previousLabel: previous, total });
    };

    const pending: Line[] = [];
    for (const line of mine) {
      const row = rows.find((r) => !taken.has(r) && normLabel(label(r)) === normLabel(line.subcategory));
      if (row !== undefined) {
        if (used(row)) throw new Error(`${block.category}/${line.subcategory}: row ${row} already has a value`);
        claim(line, row, "existing");
      } else pending.push(line);
    }
    const isFree = (r: number) => !taken.has(r) && !used(r) && (label(r) === null || FREE.test(label(r) ?? ""));
    const isUnusedTemplate = (r: number) => !taken.has(r) && !used(r) && !neededKeys.has(normLabel(label(r)));
    for (const line of pending) {
      const refRow = rows.find((r) => normLabel(reference[`${block.labelCol}${r}`]?.label) === normLabel(line.subcategory));
      if (refRow !== undefined && isUnusedTemplate(refRow)) {
        claim(line, refRow, "renamed_like_reference");
        continue;
      }
      const free = rows.find(isFree);
      if (free !== undefined) {
        claim(line, free, "free_slot");
        continue;
      }
      const spare = [...rows].reverse().find(isUnusedTemplate);
      if (spare === undefined) throw new Error(`${block.category}: no row left for ${line.subcategory}`);
      claim(line, spare, "renamed_unused");
    }
  }
  const unknown = lines.filter((l) => !BLOCKS.some((b) => b.category === l.category));
  if (unknown.length) throw new Error(`unknown categories: ${[...new Set(unknown.map((l) => l.category))].join(", ")}`);
  return { edits, placements };
}
