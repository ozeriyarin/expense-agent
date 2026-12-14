import { describe, expect, it } from "vitest";
import { parseIsracardPdf, type PdfItem } from "../../src/parsers/isracard-pdf.js";
import { isPdf } from "../../src/parsers/pdf.js";

// A made-up statement in Isracard's layout: column right edges as in the real template, invented merchants and sums.
const at = (page: number, y: number) => (str: string, rightEdge: number, width = 20): PdfItem => ({ str, x: rightEdge - width, y, width, page });

function statement(): PdfItem[] {
  const items: PdfItem[] = [];
  const row = (page: number, y: number, cells: Array<[string, number]>) => { const put = at(page, y); for (const [s, r] of cells) items.push(put(s, r)); };
  row(1, 693, [["פרוט", 524], ["פעולותיך", 500], ["לתאריך:", 470], ["10/02/26", 430]]);
  row(1, 672, [["סוג", 524], ["כרטיס:", 505], ["כרטיס", 400], ["שמסתיים", 370], ["בספרות:", 335], ["1234", 316]]);
  // abroad table: one dollar purchase, its city on a second line, then the table total
  row(1, 543, [["תאריך", 524], ["סוג", 488], ["שם", 479], ["בית", 467], ["העסק", 455], ["סכום", 377], ["מקורי", 360], ["סכום", 332], ["ב-$", 315], ["תאריך", 289], ["המרה", 269], ["שער", 248], ["סכום", 221], ["עמלה", 204], ["סכום", 181], ["החיוב", 165]]);
  row(1, 517, [["05/01/26", 524], ["א", 488], ["FAKE CLOUD INC", 452], ["10.00", 370], ["$", 377], ["06/01/26", 289], ["3.5000", 248], ["35.00", 221], ["35.00", 181]]);
  row(1, 509, [["NOWHERE CITY", 427]]);
  row(1, 400, [["סה\"כ", 518], ["חיוב", 496], ["לתאריך", 460], ["10/02/26", 420], ["35.00", 181]]);
  // domestic table: a standing order, an installment, a total for one charge date, a row after it, then page 2
  row(1, 298, [["תאריך", 524], ["כרטיס", 478], ["שם", 442], ["בית", 429], ["עסק", 414], ["ענף", 356], ["סכום", 305], ["סכום", 262], ["פירוט", 218], ["נוסף", 197]]);
  row(1, 280, [["03/01/26", 524], ["ה.", 478], ["קבע", 465], ["ביטוח", 442], ["בדיוני", 420], ["ביטוח", 356], ["50.00", 305], ["50.00", 262]]);
  row(1, 250, [["סה\"כ", 518], ["חיוב", 496], ["לתאריך", 460], ["15/01/26", 420], ["50.00", 262]]);
  row(1, 245, [["01/01/26", 524], ["חנות", 442], ["ריהוט", 425], ["בית", 356], ["900.00", 305], ["300.00", 262], ["תשלום", 218], ["1", 197], ["מתוך", 190], ["3", 175]]);
  row(1, 240, [["20/01/26", 524], ["קפה", 442], ["בדיוני", 425], ["מסעדות", 356], ["-12.00", 305], ["-12.00", 262]]);
  row(2, 760, [["תאריך", 524], ["כרטיס", 478], ["שם", 442], ["בית", 429], ["עסק", 414], ["ענף", 356], ["סכום", 305], ["סכום", 262], ["פירוט", 218], ["נוסף", 197]]);
  row(2, 740, [["25/01/26", 524], ["סופר", 442], ["בדיוני", 425], ["מזון", 356], ["1,000.00", 305], ["1,000.00", 262]]);
  row(2, 700, [["סה\"כ", 518], ["חיוב", 496], ["לתאריך", 460], ["10/02/26", 420], ["1,288.00", 262], ["סה\"כ", 200], ["הנחה", 180], ["5.00", 160]]);
  row(2, 690, [["סה\"כ", 518], ["חיוב", 496], ["לתאריך", 460], ["10/02/26", 420], ["1,288.00", 262], ["ש\"ח", 240]]);
  row(2, 680, [["סה\"כ", 518], ["חיוב", 496], ["בניכוי", 470], ["ההנחה", 450], ["לתאריך", 430], ["10/02/26", 400], ["1,283.00", 262]]);
  row(2, 400, [["קרדיט", 524], ["9.99%", 441], ["01/01/2026", 300]]); // rate table below: 4-digit years are never rows
  return items;
}

describe("Isracard statement PDF (spec v13 L6)", () => {
  it("reads both tables in shekels, keeps rows after a mid-table total, and nets the discount", () => {
    const r = parseIsracardPdf(statement());
    expect(r.warnings).toEqual([]);
    expect(r.account).toBe("1234");
    expect(r.transactions.map((t) => [t.date, t.merchant, t.amount, t.kind, t.originalAmount, t.originalCurrency])).toEqual([
      ["2026-01-05", "FAKE CLOUD INC", 35, "purchase", 10, "USD"],
      ["2026-01-03", "ביטוח בדיוני", 50, "standing_order", null, null],
      ["2026-01-01", "חנות ריהוט", 300, "installment", 900, "ILS"],
      ["2026-01-20", "קפה בדיוני", -12, "refund", null, null],
      ["2026-01-25", "סופר בדיוני", 1000, "purchase", null, null],
    ]);
    expect(r.transactions.map((t) => t.billingDate)).toEqual(["2026-02-10", "2026-01-15", "2026-02-10", "2026-02-10", "2026-02-10"]);
    expect(r.transactions.every((t) => t.source === "isracard")).toBe(true);
    expect(r.statementTotal).toBe(35 + 50 + 1283);
  });

  it("nets a discount line even when a row sits between it and its gross total", () => {
    const items = statement();
    const discount = items.filter((i) => i.page === 2 && i.y === 680);
    for (const i of discount) i.y = 660;
    items.push({ str: "x", x: 0, y: 670, width: 1, page: 2 });
    expect(parseIsracardPdf(items).statementTotal).toBe(35 + 50 + 1283);
  });

  it("dates rows after the last total by the statement header", () => {
    const items = statement().filter((i) => !(i.page === 2 && i.y >= 680 && i.y <= 700));
    const r = parseIsracardPdf(items);
    expect(r.transactions.at(-1)!.billingDate).toBe("2026-02-10");
    expect(r.warnings).toContain("rows do not add up to the printed totals");
  });

  it("warns when the rows do not add up to the printed totals", () => {
    const items = statement().filter((i) => i.str !== "FAKE CLOUD INC");
    expect(parseIsracardPdf(items).warnings).toEqual([expect.stringMatching(/^row \d+: skipped \(no merchant\)$/), "rows do not add up to the printed totals"]);
  });

  it("knows a PDF by its first bytes", () => {
    expect(isPdf(new TextEncoder().encode("%PDF-1.7"))).toBe(true);
    expect(isPdf(new Uint8Array([0x50, 0x4b, 3, 4]))).toBe(false);
  });
});
