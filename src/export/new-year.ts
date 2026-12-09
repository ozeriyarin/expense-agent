import * as XLSX from "xlsx";
import { HEBREW_MONTHS, snapshotOf } from "../eval/truth.js";
import { BLOCKS } from "./month-sheet.js";
import { editWorkbookCells, type CellEdit } from "./xlsx-cells.js";

/**
 * Next year's workbook from this year's (spec v8 Y2-Y4): every month sheet gets December's row names and empty (0)
 * amounts in the block grids; totals formulas, "סיכום שנתי", "המאזן שלי" and the other sheets stay as they are.
 */
export function newYearBook(previous: Uint8Array): Uint8Array {
  const wb = XLSX.read(previous, { type: "buffer", cellFormula: true });
  const december = wb.Sheets[HEBREW_MONTHS[11]!];
  if (!december) throw new Error(`the workbook has no sheet ${HEBREW_MONTHS[11]}`);
  const labels = snapshotOf(december);
  let book = previous;
  for (const name of HEBREW_MONTHS) {
    const sheet = wb.Sheets[name];
    if (!sheet) continue;
    // Only cells the sheet has, or a December row name to copy in: an absent amount cell is already empty.
    const edits = BLOCKS.flatMap((b) => Array.from({ length: b.last - b.first + 1 }, (_, i) => b.first + i).flatMap((r): CellEdit[] => {
      const label = `${b.labelCol}${r}`, value = `${b.valueCol}${r}`, text = labels[label]?.label ?? "";
      return [
        ...(sheet[label] || text ? [{ ref: label, kind: "text" as const, text }] : []),
        ...(sheet[value] ? [{ ref: value, kind: "number" as const, value: 0 }] : []),
      ];
    }));
    book = editWorkbookCells(book, name, edits);
  }
  return book;
}
