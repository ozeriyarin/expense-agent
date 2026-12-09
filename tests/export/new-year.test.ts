import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { HEBREW_MONTHS, snapshotOf } from "../../src/eval/truth.js";
import { newYearBook } from "../../src/export/new-year.js";

// Synthetic book: invented labels and amounts only. H/J rows 15-29 is the housing block.
function book(): Uint8Array {
  const wb = XLSX.utils.book_new();
  HEBREW_MONTHS.forEach((name, i) => {
    const ws: XLSX.WorkSheet = { "!ref": "A1:Z50" };
    ws["H15"] = { t: "s", v: i === 11 ? "שכר דירה" : "ארנונה" };
    ws["J15"] = { t: "n", v: 1000 + i, f: "900+100" };
    ws["H16"] = { t: "s", v: i === 11 ? "רשמו הוצאה בלחיצה" : "מים" };
    ws["J16"] = { t: "n", v: 75 };
    ws["J14"] = { t: "n", v: 1075 + i, f: "SUM(J15:J29)" };
    XLSX.utils.book_append_sheet(wb, ws, name);
  });
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["נכסים", 50000], ["התחייבויות", 12000]]), "המאזן שלי");
  const summary: XLSX.WorkSheet = { "!ref": "A1:B2", A1: { t: "n", v: 99, f: "ינואר!J14+דצמבר!J14" } };
  XLSX.utils.book_append_sheet(wb, summary, "סיכום שנתי");
  return new Uint8Array(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer);
}

describe("next year's workbook (spec v8 Y2-Y4)", () => {
  it("every month gets December's row names and empty amounts; totals, the summary and the balance sheet stay", () => {
    const before = book();
    const after = XLSX.read(newYearBook(before), { type: "buffer", cellFormula: true });
    const old = XLSX.read(before, { type: "buffer", cellFormula: true });
    for (const name of HEBREW_MONTHS) {
      const s = snapshotOf(after.Sheets[name]!);
      expect([s["H15"]?.label, s["H16"]?.label]).toEqual(["שכר דירה", "רשמו הוצאה בלחיצה"]);
      expect([s["J15"]?.value, s["J16"]?.value]).toEqual([0, 0]);
      expect(after.Sheets[name]!["J15"]!.f).toBeUndefined(); // the amount formula is gone
      expect(after.Sheets[name]!["J14"]!.f).toBe("SUM(J15:J29)"); // the total formula stays
    }
    expect(snapshotOf(after.Sheets["המאזן שלי"]!)).toEqual(snapshotOf(old.Sheets["המאזן שלי"]!));
    expect(after.Sheets["סיכום שנתי"]!["A1"]!.f).toBe("ינואר!J14+דצמבר!J14");
  });

  it("refuses a book with no December sheet", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["x"]]), "ינואר");
    expect(() => newYearBook(new Uint8Array(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer))).toThrow(/דצמבר/);
  });
});
