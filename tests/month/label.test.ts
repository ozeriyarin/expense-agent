import { describe, expect, it } from "vitest";
import { openDb } from "../../src/db/client.js";
import { loadMonthRows, type MonthRow } from "../../src/month/index.js";
import { saveSheetLabels, sheetCheck, sheetLabels } from "../../src/month/label.js";

// Synthetic merchants, labels and amounts only.
const SUPER = "סופר, מזון ופארם";
let nextId = 1;
const row = (merchant: string, amount: number, extra: Partial<MonthRow> = {}): MonthRow => ({
  id: nextId++, source: "isracard", account: "0000", date: "2026-04-05", billingDate: null, merchant, amount, currency: "ILS", originalAmount: null, originalCurrency: null,
  kind: "purchase", reference: null, notes: null, provisional: false, row: 1, excluded: false, excludedReason: null, duplicateGroup: null, question: null,
  category: null, subcategory: null, openQuestion: false, ...extra,
});

describe("labels from the owner's sheet (spec v13)", () => {
  it("labels only unlabelled, counted file rows the sheet names unambiguously", () => {
    const a = row("סופר א", 10);
    const b = row("חנות ב", 25);
    const c = row("חנות ג", 25);
    const done = row("סופר א", 30, { category: SUPER, subcategory: "קניות בסופר" });
    const chat = row("מזומן", 12, { source: "chat" as MonthRow["source"] });
    const out = row("סופר א", 7, { excluded: true });
    const r = sheetLabels("2026-04", [a, b, c, done, chat, out], [
      { category: SUPER, subcategory: "קניות בסופר", components: [10, 30, 7] },
      { category: "פנאי ובילויים", subcategory: "קולנוע", components: [25, 12] },
    ]);
    expect(r.labels).toEqual([{ id: a.id, category: SUPER, subcategory: "קניות בסופר" }]);
    expect(r).toMatchObject({ components: 5, ambiguous: 1, unmatched: 2 });
  });

  it("lists every line whose labelled rows differ from the sheet, and labels the sheet lacks", () => {
    const rows = [
      row("סופר א", 10, { category: SUPER, subcategory: "קניות בסופר" }),
      row("סופר א", 20, { category: SUPER, subcategory: "קניות בסופר" }),
      row("חנות ב", 25, { category: "פנאי ובילויים", subcategory: "קולנוע" }),
      row("חנות ד", 8, { category: "פנאי ובילויים", subcategory: "ספרים" }),
      row("מעסיק בדיוני", -900, { kind: "salary", category: "הכנסות", subcategory: "משכורת" }),
    ];
    expect(sheetCheck(rows, [
      { category: SUPER, subcategory: "קניות בסופר", components: [10, 20] },
      { category: "פנאי ובילויים", subcategory: "קולנוע", components: [25, 40] },
      { category: "הכנסות", subcategory: "משכורת", components: [900] },
    ])).toEqual([
      { category: "פנאי ובילויים", subcategory: "ספרים", sheet: 0, db: 8 },
      { category: "פנאי ובילויים", subcategory: "קולנוע", sheet: 65, db: 25 },
    ]);
  });

  it("writes the labels as the sheet's, never over a label already set", async () => {
    const db = await openDb(":memory:");
    const insert = (hash: string, merchant: string, category: string | null) =>
      db.execute({ sql: "INSERT INTO transactions (txn_hash, source, account, date, merchant, amount, currency, kind, category) VALUES (?, 'isracard', '0000', '2026-04-05', ?, 10, 'ILS', 'purchase', ?)", args: [hash, merchant, category] });
    await insert("h1", "סופר א", null);
    await insert("h2", "סופר ב", "פנאי ובילויים");
    const [first, second] = await loadMonthRows(db, "2026-04");
    await saveSheetLabels(db, [{ id: first!.id, category: SUPER, subcategory: "קניות בסופר" }, { id: second!.id, category: SUPER, subcategory: "קניות בסופר" }]);
    const r = await db.execute("SELECT merchant, category, subcategory, confidence, categorized_by FROM transactions ORDER BY id");
    expect(r.rows.map((x) => [x["merchant"], x["category"], x["categorized_by"]])).toEqual([["סופר א", SUPER, "sheet"], ["סופר ב", "פנאי ובילויים", null]]);
  });
});
