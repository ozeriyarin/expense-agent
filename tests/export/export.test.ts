import { strToU8, unzipSync, zipSync } from "fflate";
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { formulaOf, planMonth, slotKey, type SheetSnapshot } from "../../src/export/month-sheet.js";
import { editSheetXml, editWorkbookCells, forceRecalcOnLoad } from "../../src/export/xlsx-cells.js";

function workbookWithChart(): Uint8Array {
  const ws = XLSX.utils.aoa_to_sheet([
    ["label", "", "amount"],
    ["שכר דירה", "", 0],
    ["רשמו הוצאה בלחיצה", "", 0],
  ]);
  ws["C4"] = { t: "n", f: "SUM(C2:C3)", v: 0 };
  ws["!ref"] = "A1:C4";
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["other"]]), "אוקטובר");
  XLSX.utils.book_append_sheet(wb, ws, "נובמבר");
  const base = unzipSync(new Uint8Array(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer));
  base["xl/charts/chart1.xml"] = strToU8("<chart>keep me</chart>");
  return zipSync(base);
}

describe("xlsx cell editor", () => {
  it("writes labels and formulas into one sheet, keeps other parts, and forces recalculation", () => {
    const before = workbookWithChart();
    const after = editWorkbookCells(before, "נובמבר", [
      { ref: "C2", kind: "formula", formula: "4100", cached: 4100 },
      { ref: "A3", kind: "text", text: 'שם "בדוי" & co' },
      { ref: "C3", kind: "formula", formula: "100.5+200.25-50.35", cached: 250.4 },
    ]);
    const files = unzipSync(after);
    expect(new TextDecoder().decode(files["xl/charts/chart1.xml"])).toBe("<chart>keep me</chart>");
    expect(new TextDecoder().decode(files["xl/workbook.xml"])).toContain('fullCalcOnLoad="1"');
    const wb = XLSX.read(after, { type: "buffer", cellFormula: true });
    const ws = wb.Sheets["נובמבר"]!;
    expect(ws["A3"]?.v).toBe('שם "בדוי" & co');
    expect(ws["C2"]?.f).toBe("4100");
    expect(ws["C3"]?.f).toBe("100.5+200.25-50.35");
    expect(ws["C4"]?.f).toBe("SUM(C2:C3)");
    expect(wb.Sheets["אוקטובר"]?.["A1"]?.v).toBe("other");
  });

  it("keeps a cell's style, replaces self-closing cells, and inserts missing cells in column order", () => {
    const xml = '<sheetData><row r="5"><c r="B5" s="3" t="s"><v>7</v></c><c r="D5" s="9"/></row></sheetData>';
    const out = editSheetXml(xml, [
      { ref: "B5", kind: "text", text: "x" },
      { ref: "D5", kind: "formula", formula: "1+2", cached: 3 },
      { ref: "C5", kind: "formula", formula: "4", cached: 4 },
    ]);
    expect(out).toBe('<sheetData><row r="5"><c r="B5" s="3" t="inlineStr"><is><t xml:space="preserve">x</t></is></c><c r="C5"><f>4</f><v>4</v></c><c r="D5" s="9"><f>1+2</f><v>3</v></c></row></sheetData>');
    expect(() => editSheetXml(xml, [{ ref: "A9", kind: "text", text: "y" }])).toThrow(/row of A9/);
  });

  it("sets fullCalcOnLoad whether or not calcPr exists", () => {
    expect(forceRecalcOnLoad('<workbook><calcPr calcId="1"/></workbook>')).toBe('<workbook><calcPr fullCalcOnLoad="1" calcId="1"/></workbook>');
    expect(forceRecalcOnLoad("<workbook><sheets/></sheets><extLst/></workbook>")).toBe('<workbook><sheets/></sheets><calcPr fullCalcOnLoad="1"/><extLst/></workbook>');
  });

  it("opens a self-closing empty row before inserting, without touching the next row", () => {
    const xml = '<sheetData><row r="30" spans="1:26"/><row r="31"><c r="A31"><v>1</v></c></row></sheetData>';
    expect(editSheetXml(xml, [{ ref: "Z30", kind: "formula", formula: "5", cached: 5 }])).toBe(
      '<sheetData><row r="30" spans="1:26"><c r="Z30"><f>5</f><v>5</v></c></row><row r="31"><c r="A31"><v>1</v></c></row></sheetData>',
    );
  });
});

describe("month sheet planner", () => {
  const sheet: SheetSnapshot = {
    D15: { label: "משכורת 1 - אבטחה" }, F15: { value: 0 },
    D16: { label: "משכורת 2 - פיתוח" }, F16: { value: 0 },
    D17: { label: "ביט" }, F17: { value: 0 },
    D18: { label: "רשמו הכנסה בלחיצה" }, F18: { value: 0 },
    H15: { label: "שכר דירה" }, J15: { value: 0 },
    H16: { label: "ארנונה" }, J16: { value: 500 },
    H17: { label: "גז" }, J17: { value: 0 },
  };
  const reference: SheetSnapshot = { D16: { label: "משכורת בדיונית" } };

  it("uses matching rows, the reference month's row, free slots, then the last unused template row", () => {
    const { edits, placements } = planMonth(
      sheet,
      [
        { category: "הכנסות", subcategory: "ביט", amounts: [1100, 2000, 35] },
        { category: "הכנסות", subcategory: "משכורת בדיונית", amounts: [5432.1] },
        { category: "הכנסות", subcategory: "דמי אבטלה", amounts: [3000] },
        { category: "דיור", subcategory: "שכר דירה", amounts: [4100] },
        { category: "דיור", subcategory: "קניות לבית", amounts: [14, 51.6] },
      ],
      reference,
    );
    expect(placements.map((p) => [p.subcategory, p.row, p.how])).toEqual([
      ["ביט", 17, "existing"],
      ["משכורת בדיונית", 16, "renamed_like_reference"],
      ["דמי אבטלה", 18, "free_slot"],
      ["שכר דירה", 15, "existing"],
      ["קניות לבית", 18, "free_slot"], // empty label row counts as free
    ]);
    expect(edits).toContainEqual({ ref: "F17", kind: "formula", formula: "1100+2000+35", cached: 3135 });
    expect(edits).toContainEqual({ ref: "D16", kind: "text", text: "משכורת בדיונית" });
    expect(edits.some((e) => e.ref === "J16")).toBe(false); // a row with a value is never touched
  });

  describe("a full block asks the owner instead of replacing a label (decision 2026-12-06)", () => {
    const full: SheetSnapshot = {};
    for (let r = 15; r <= 29; r++) {
      full[`H${r}`] = { label: r === 27 ? "שונות" : `תבנית ${r}` };
      full[`J${r}`] = { value: r === 29 ? 10 : 0 };
    }
    const line = { category: "דיור", subcategory: "קניות לבית", amounts: [5, 7.5] };

    it("returns a need with the rows that have no money and the שונות row, and writes nothing for it", () => {
      const { edits, placements, needs } = planMonth(full, [line]);
      expect(placements).toEqual([]);
      expect(edits).toEqual([]);
      expect(needs).toEqual([{ category: "דיור", subcategory: "קניות לבית", total: 12.5, options: [...Array.from({ length: 14 }, (_, i) => 15 + i).filter((r) => r !== 27).map((r) => `replace:תבנית ${r}`), "merge:שונות"] }]);
    });

    it("replace: takes the row the owner picked", () => {
      const { placements, needs } = planMonth(full, [line], {}, { [slotKey("דיור", "קניות לבית")]: "replace:תבנית 20" });
      expect(needs).toEqual([]);
      expect(placements[0]).toMatchObject({ row: 20, how: "replaced_by_owner", previousLabel: "תבנית 20" });
    });

    it("merge: adds the amounts to the שונות row", () => {
      const { edits, placements, needs } = planMonth(full, [line, { category: "דיור", subcategory: "שונות", amounts: [3] }], {}, { [slotKey("דיור", "קניות לבית")]: "merge:שונות" });
      expect(needs).toEqual([]);
      expect(placements.map((p) => [p.subcategory, p.row, p.how])).toEqual([["שונות", 27, "existing"]]);
      expect(edits).toContainEqual({ ref: "J27", kind: "formula", formula: "5+7.5+3", cached: 15.5 });
    });
  });

  it("refuses unknown categories and rows that already hold a value", () => {
    expect(() => planMonth(sheet, [{ category: "אחר", subcategory: "x", amounts: [1] }])).toThrow(/unknown categories/);
    expect(() => planMonth(sheet, [{ category: "דיור", subcategory: "ארנונה", amounts: [1] }])).toThrow(/already has a value/);
  });

  it("writes refunds as minus components", () => {
    expect(formulaOf([100.5, 200.25, -50.35])).toBe("100.5+200.25-50.35");
  });
});
