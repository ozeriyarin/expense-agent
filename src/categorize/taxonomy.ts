import { BLOCKS, FREE, type SheetSnapshot } from "../export/month-sheet.js";

/** Category (one of the 12 sheet blocks) -> its row labels, sorted. */
export type Taxonomy = Record<string, string[]>;

export const CATEGORIES = BLOCKS.map((b) => b.category) as [string, ...string[]];

/**
 * Reads the labels the owner actually used: a label counts when its amount cell holds a non-zero value.
 * Template placeholders ("רשמו ... בלחיצה") never count. Labels are merged across all given month sheets.
 */
export function taxonomyFromSheets(sheets: readonly SheetSnapshot[]): Taxonomy {
  const sets = new Map<string, Set<string>>(BLOCKS.map((b) => [b.category, new Set<string>()]));
  for (const sheet of sheets) {
    for (const block of BLOCKS) {
      for (let row = block.first; row <= block.last; row += 1) {
        const label = sheet[`${block.labelCol}${row}`]?.label?.trim();
        const value = sheet[`${block.valueCol}${row}`]?.value;
        if (!label || FREE.test(label) || !value) continue;
        sets.get(block.category)!.add(label);
      }
    }
  }
  return Object.fromEntries([...sets].map(([category, labels]) => [category, [...labels].sort((a, b) => a.localeCompare(b, "he"))]));
}

export function isKnownLabel(taxonomy: Taxonomy, category: string, subcategory: string): boolean {
  return taxonomy[category]?.includes(subcategory) ?? false;
}
