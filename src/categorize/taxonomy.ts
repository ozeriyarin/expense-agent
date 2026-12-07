import { BLOCKS, FREE, type SheetSnapshot } from "../export/month-sheet.js";

/**
 * Old label -> the owner's current name, per category (private seed `label-aliases.csv`: category,from,to).
 * Used when a row was renamed between months, so the model and the eval see one name.
 */
export type Aliases = Map<string, string>;

export function parseAliases(csvRows: readonly string[][]): Aliases {
  const [header, ...rows] = csvRows;
  if (header?.map((h) => h.trim()).join(",") !== "category,from,to") throw new Error("label aliases: header must be category,from,to");
  return new Map(rows.map((r) => [`${(r[0] ?? "").trim()}|${(r[1] ?? "").trim()}`, (r[2] ?? "").trim()]));
}

export function aliasLabel(aliases: Aliases, category: string, label: string): string {
  return aliases.get(`${category}|${label}`) ?? label;
}

/** Category (one of the 12 sheet blocks) -> its row labels, sorted. */
export type Taxonomy = Record<string, string[]>;

export const CATEGORIES = BLOCKS.map((b) => b.category) as [string, ...string[]];

/**
 * Reads the labels the owner actually used: a label counts when its amount cell holds a non-zero value.
 * Template placeholders ("רשמו ... בלחיצה") never count. Labels are merged across all given month sheets.
 */
export function taxonomyFromSheets(sheets: readonly SheetSnapshot[], aliases: Aliases = new Map()): Taxonomy {
  const sets = new Map<string, Set<string>>(BLOCKS.map((b) => [b.category, new Set<string>()]));
  for (const sheet of sheets) {
    for (const block of BLOCKS) {
      for (let row = block.first; row <= block.last; row += 1) {
        const label = sheet[`${block.labelCol}${row}`]?.label?.trim();
        const value = sheet[`${block.valueCol}${row}`]?.value;
        if (!label || FREE.test(label) || !value) continue;
        sets.get(block.category)!.add(aliasLabel(aliases, block.category, label));
      }
    }
  }
  return Object.fromEntries([...sets].map(([category, labels]) => [category, [...labels].sort((a, b) => a.localeCompare(b, "he"))]));
}

export function isKnownLabel(taxonomy: Taxonomy, category: string, subcategory: string): boolean {
  return subcategory !== "" && (taxonomy[category]?.includes(subcategory) ?? false);
}
