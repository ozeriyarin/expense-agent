import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { taxonomyFromSheets } from "../../src/categorize/taxonomy.js";
import { createCore, type Ladder, type Step } from "../../src/core/index.js";
import { openDb } from "../../src/db/client.js";
import { loadEvalSet } from "../../src/eval/dataset.js";
import { loadMonthRows, type MonthRow } from "../../src/month/index.js";
import { estimateLabel, labelMonth, monthOver, saveSheetLabels, sheetCheck, sheetLabels, type LabelDeps } from "../../src/month/label.js";
import { LocalStore } from "../../src/store/index.js";
import { BrainProvider } from "../fixtures/brain-provider.js";

// Synthetic merchants, labels and amounts only.
const SUPER = "סופר, מזון ופארם";
let nextId = 1;
const row = (merchant: string, amount: number, extra: Partial<MonthRow> = {}): MonthRow => ({
  id: nextId++, source: "isracard", account: "0000", date: "2026-04-05", billingDate: null, merchant, amount, currency: "ILS", originalAmount: null, originalCurrency: null,
  kind: "purchase", reference: null, notes: null, provisional: false, row: 1, excluded: false, excludedReason: null, duplicateGroup: null, question: null,
  category: null, subcategory: null, openQuestion: false, ...extra,
});

describe("labels from the owner's sheet (spec v13)", () => {
  it("counts a month as over on the 11th of the next one, when its sheet closes", () => {
    expect(monthOver("2026-11")).toBe("2026-12-11");
    expect(monthOver("2026-12")).toBe("2027-01-11");
  });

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

describe("npm run label on a hand-filled month (spec v13)", () => {
  async function setup() {
    const dir = mkdtempSync(join(tmpdir(), "label-"));
    const ws: XLSX.WorkSheet = { "!ref": "A1:Z50" };
    ws["L33"] = { t: "s", v: "קניות בסופר" };
    ws["N33"] = { t: "n", v: 30, f: "10+20" };
    ws["P33"] = { t: "s", v: "בתי קפה" };
    ws["R33"] = { t: "n", v: 99 }; // an owner-typed sum no row matches
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "אוקטובר");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["x"]]), "נובמבר");
    writeFileSync(join(dir, "book 2026.xlsx"), XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer);
    const db = await openDb(":memory:");
    const insert = (hash: string, date: string, merchant: string, amount: number) =>
      db.execute({ sql: "INSERT INTO transactions (txn_hash, source, account, date, merchant, amount, currency, kind) VALUES (?, 'isracard', '0000', ?, ?, ?, 'ILS', 'purchase')", args: [hash, date, merchant, amount] });
    await insert("h1", "2026-10-03", "סופר בדיוני", 10);
    await insert("h2", "2026-10-09", "סופר בדיוני", 20);
    await insert("h3", "2026-10-12", "קפה בדיוני", 15);
    await insert("h4", "2026-11-02", "קפה בדיוני", 18);
    const brain = new BrainProvider({ "fake-cheap": () => ({ category: "פנאי ובילויים", subcategory: "בתי קפה", confidence: 0.95 }) });
    const rung = { provider: "fake" as const, model: "fake-cheap", maxRetries: 0, timeoutMs: 1000, backoffMs: 1 };
    const ladders = Object.fromEntries(["guard", "categorize", "escalate", "ask", "report", "chat"].map((s) => [s, [rung]])) as Record<Step, Ladder>;
    const taxonomy = taxonomyFromSheets([{ L33: { label: "קניות בסופר" }, N33: { value: 1 }, P33: { label: "בתי קפה" }, R33: { value: 1 } }]);
    const deps: LabelDeps = {
      db, exports: new LocalStore(join(dir, "exports")), books: new LocalStore(dir), workbook: "book 2026.xlsx", taxonomy, examples: [],
      core: createCore({ providers: { fake: brain }, budget: { softUsd: 2, hardUsd: 3 }, ladders }), aliases: new Map(), today: "2026-12-14",
    };
    return { dir, db, deps };
  }

  it("estimates, labels from the sheet, sends the rest to the model, stops on a difference, closes on --close", async () => {
    const { dir, db, deps } = await setup();
    const before = readFileSync(join(dir, "book 2026.xlsx"));

    expect(await estimateLabel("2026-10", deps)).toMatchObject({ matched: 2, ruleCovered: 0, leftovers: 1 });
    expect((await db.execute("SELECT count(*) AS n FROM transactions WHERE category IS NOT NULL")).rows[0]!["n"]).toBe(0);

    const first = await labelMonth("2026-10", deps);
    expect(first).toMatchObject({ stage: "questions", matched: 2, diffs: [{ subcategory: "בתי קפה", sheet: 99, db: 15 }] });
    const rows = await loadMonthRows(db, "2026-10");
    expect(rows.map((r) => [r.merchant, r.subcategory])).toEqual([["סופר בדיוני", "קניות בסופר"], ["סופר בדיוני", "קניות בסופר"], ["קפה בדיוני", "בתי קפה"]]);
    expect((await loadEvalSet(db)).map((r) => r.amount)).toEqual([10, 20]);

    const closed = await labelMonth("2026-10", deps, true);
    expect(closed).toMatchObject({ stage: "done", matched: 0 });
    expect((await labelMonth("2026-10", deps)).stage).toBe("done");
    expect(readFileSync(join(dir, "book 2026.xlsx")).equals(before)).toBe(true);
  });

  it("refuses a month not over, an empty sheet, and a month in a month run", async () => {
    const { db, deps } = await setup();
    expect((await labelMonth("2026-12", deps)).message).toMatch(/not over/);
    expect((await labelMonth("2026-11", deps)).message).toMatch(/no filled lines/);
    await db.execute("INSERT INTO month_runs (month, stage) VALUES ('2026-10', 'review')");
    expect((await labelMonth("2026-10", deps)).message).toMatch(/in a month run/);
  });
});
