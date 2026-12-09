import { describe, expect, it } from "vitest";
import { cellTerms, sheetTerms, type Ledger, type Terms } from "../../src/chat/ledger.js";
import { openDb } from "../../src/db/client.js";
import { monthDetail } from "../../src/insights/detail.js";

// Synthetic only: invented merchants, labels and amounts.
const FUN = "פנאי ובילויים";
let n = 0;
async function row(db: Awaited<ReturnType<typeof openDb>>, date: string, merchant: string, amount: number, sub: string, extra = "") {
  n += 1;
  await db.execute({
    sql: `INSERT INTO transactions (txn_hash, source, account, date, merchant, amount, currency, kind, category, subcategory${extra ? ", excluded" : ""})
          VALUES (?, 'cal', 'x', ?, ?, ?, 'ILS', 'purchase', ?, ?${extra ? ", 1" : ""})`,
    args: [`h${n}`, date, merchant, amount, FUN, sub],
  });
}

describe("פירוט data (spec v9 P2, P4)", () => {
  it("reads a cell's separate amounts from a plain sum formula, else its value", () => {
    expect(cellTerms(465, "=120+45+300")).toEqual([120, 45, 300]);
    expect(cellTerms(80, "100-20")).toEqual([100, -20]);
    expect(cellTerms(77, undefined)).toEqual([77]);
    expect(cellTerms(50, "SUM(A1:A3)")).toEqual([50]);
    const terms = sheetTerms({ P33: { v: "בתי קפה" }, R33: { v: 165, f: "120+45" }, P34: { v: "סרטים" }, R34: { v: 0 } });
    expect(terms).toEqual({ [FUN]: { "בתי קפה": [120, 45] } });
  });

  it("a closed month lists stored rows that add up, marks the ones that do not, and falls back to the sheet's amounts", async () => {
    const db = await openDb(":memory:");
    await row(db, "2026-10-03", "קפה אחד", 48, "בתי קפה");
    await row(db, "2026-10-20", "קפה שניים", 22, "בתי קפה");
    await row(db, "2026-10-21", "קפה מוסתר", 999, "בתי קפה", "excluded");
    await row(db, "2026-10-05", "קולנוע", 60, "סרטים");
    const ledger: Ledger = new Map([["2026-10", { [FUN]: { "בתי קפה": 70, "סרטים": 90, "הופעות": 300 } }]]);
    const terms = new Map<string, Terms>([["2026-10", { [FUN]: { "הופעות": [100, 200] } }]]);
    const d = await monthDetail(db, ledger, terms, "2026-10", FUN, null);
    expect(d.closed).toBe(true);
    expect(d.labels.map((l) => [l.label, l.from, l.total, l.sheetTotal, l.charges.map((c) => c.merchant ?? c.amount)])).toEqual([
      ["הופעות", "sheet", 300, null, [100, 200]],
      ["סרטים", "rows", 90, 90, ["קולנוע"]],
      ["בתי קפה", "rows", 70, null, ["קפה אחד", "קפה שניים"]],
    ]);
    expect(d.total).toBe(460);
  });

  it("an open month lists only the stored rows; one label narrows it", async () => {
    const db = await openDb(":memory:");
    await row(db, "2026-12-02", "קפה אחד", 18, "בתי קפה");
    await row(db, "2026-12-04", "קולנוע", 40, "סרטים");
    const d = await monthDetail(db, new Map(), new Map(), "2026-12", FUN, "בתי קפה");
    expect([d.closed, d.total, d.labels.map((l) => l.label)]).toEqual([false, 18, ["בתי קפה"]]);
  });
});
