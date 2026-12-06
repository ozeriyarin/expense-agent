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
  how: "existing" | "renamed_like_reference" | "free_slot" | "replaced_by_owner";
  previousLabel: string | null;
  total: number;
}

/**
 * A line that found no row: its block is full. The owner chooses (decision 2026-12-06): `replace:<label>` gives up a row
 * with no money this month, `merge:<label>` adds the amounts to another row of the block.
 */
export interface SlotNeed {
  category: string;
  subcategory: string;
  total: number;
  options: string[];
}

/** The owner's answers, keyed by `slotKey`. */
export type SlotChoices = Record<string, string>;
export const slotKey = (category: string, subcategory: string) => `${category}|${subcategory}`;
const OTHER_ROW = "שונות";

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
 * is unused here; 3. the first free "רשמו ... בלחיצה" or empty slot; 4. the owner's choice for a full block (a row
 * to give up, or a row to add the amounts to); without one the line is returned as a need and nothing is written.
 * Rows with a value are never touched. Returns the cell edits and a report of every placement and rename.
 */
export function planMonth(sheet: SheetSnapshot, lines: Line[], reference: SheetSnapshot = {}, choices: SlotChoices = {}): { edits: CellEdit[]; placements: Placement[]; needs: SlotNeed[] } {
  const edits: CellEdit[] = [];
  const placements: Placement[] = [];
  const needs: SlotNeed[] = [];

  for (const block of BLOCKS) {
    // "merge:<label>" answers first: the amounts join that label's line, which then finds its row as usual.
    const mine: Line[] = [];
    const lineOf = (subcategory: string) => {
      let l = mine.find((x) => normLabel(x.subcategory) === normLabel(subcategory));
      if (!l) { l = { category: block.category, subcategory, amounts: [] }; mine.push(l); }
      return l;
    };
    for (const l of lines.filter((x) => x.category === block.category)) {
      const choice = choices[slotKey(l.category, l.subcategory)] ?? "";
      lineOf(choice.startsWith("merge:") ? choice.slice(6) : l.subcategory).amounts.push(...l.amounts);
    }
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
      // The block is full: a label is never replaced without the owner (decision 2026-12-06).
      const choice = choices[slotKey(line.category, line.subcategory)] ?? "";
      const chosen = choice.startsWith("replace:") ? rows.find((r) => isUnusedTemplate(r) && label(r) === choice.slice(8)) : undefined;
      if (chosen !== undefined) {
        claim(line, chosen, "replaced_by_owner");
        continue;
      }
      // The שונות row is never offered for replacing: it is where amounts can be added instead.
      const spare = rows.filter(isUnusedTemplate).map(label).filter((l): l is string => !!l && normLabel(l) !== normLabel(OTHER_ROW));
      const other = rows.some((r) => normLabel(label(r)) === normLabel(OTHER_ROW)) && normLabel(line.subcategory) !== normLabel(OTHER_ROW);
      const total = Math.round(line.amounts.reduce((s, a) => s + a, 0) * 100) / 100;
      const options = [...spare.map((l) => `replace:${l}`), ...(other ? [`merge:${OTHER_ROW}`] : [])];
      if (options.length === 0) throw new Error(`${block.category}: no row left for ${line.subcategory}`);
      needs.push({ category: block.category, subcategory: line.subcategory, total, options });
    }
  }
  const unknown = lines.filter((l) => !BLOCKS.some((b) => b.category === l.category));
  if (unknown.length) throw new Error(`unknown categories: ${[...new Set(unknown.map((l) => l.category))].join(", ")}`);
  return { edits, placements, needs };
}
