import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as XLSX from "xlsx";
import { afterAll, describe, expect, it } from "vitest";
import { taxonomyFromSheets } from "../../src/categorize/taxonomy.js";
import type { Ladder, Step } from "../../src/core/index.js";
import { openDb } from "../../src/db/client.js";
import { loadAliases, saveAliases } from "../../src/db/aliases.js";
import { ROLLING_MONTHS, examplesFrom, loadEvalSet, migrateEvalFiles, saveEvalMonth, splitByMerchant } from "../../src/eval/dataset.js";
import { LADDERS } from "../../src/core/ladders.js";
import { estimateEval, formatMisses, formatReport, onlyProviders, runEval } from "../../src/eval/run.js";
import { formulaComponents, matchTruth, sheetLines, type TruthRow } from "../../src/eval/truth.js";
import type { Transaction } from "../../src/parsers/types.js";
import { BrainProvider } from "../fixtures/brain-provider.js";

// Synthetic merchants, labels and amounts only.
const txn = (merchant: string, amount: number, date = "2026-10-05", kind: Transaction["kind"] = "purchase"): Transaction => ({
  source: "cal", account: "0000", date, billingDate: null, merchant, amount, currency: "ILS", originalAmount: null, originalCurrency: null, kind, reference: null, notes: null, provisional: false, row: 1,
});
const SUPER = "סופר, מזון ופארם";

describe("truth from the owner's sheet", () => {
  it("reads formula components and refuses anything but plain numbers", () => {
    expect(formulaComponents("=10+20.5-3")).toEqual([10, 20.5, -3]);
    expect(formulaComponents("N33+5")).toBeNull();
    expect(formulaComponents("SUM(1,2)")).toBeNull();
  });

  it("reads labelled lines from a sheet, skipping placeholders and empty cells", () => {
    const ws = XLSX.utils.aoa_to_sheet([[]]);
    ws["L33"] = { t: "s", v: "קניות בסופר" };
    ws["N33"] = { t: "n", v: 30, f: "10+20" };
    ws["L34"] = { t: "s", v: "רשמו הוצאה בלחיצה" };
    ws["N34"] = { t: "n", v: 5 };
    ws["D15"] = { t: "s", v: "משכורת" };
    ws["F15"] = { t: "n", v: 900 };
    ws["P33"] = { t: "s", v: "קולנוע" };
    ws["R33"] = { t: "n", v: 7, f: "A1+7" };
    expect(sheetLines(ws)).toEqual({
      lines: [{ category: "הכנסות", subcategory: "משכורת", components: [900] }, { category: SUPER, subcategory: "קניות בסופר", components: [10, 20] }],
      unreadable: 1,
    });
  });

  it("matches each component to one row, signs income, and never guesses between merchants", () => {
    const rows = [txn("סופר א", 10), txn("סופר א", 10, "2026-10-09"), txn("מעסיק בדיוני", -900, "2026-10-01", "salary"), txn("חנות ב", 25), txn("חנות ג", 25)];
    const r = matchTruth("2026-10", rows, [
      { category: SUPER, subcategory: "קניות בסופר", components: [10, 10] },
      { category: "הכנסות", subcategory: "משכורת", components: [900] },
      { category: "פנאי ובילויים", subcategory: "קולנוע", components: [25, 99] },
    ]);
    expect(r.truth.map((t) => [t.merchant, t.subcategory])).toEqual([["מעסיק בדיוני", "משכורת"], ["סופר א", "קניות בסופר"], ["סופר א", "קניות בסופר"]]);
    expect(r).toMatchObject({ components: 5, ambiguous: 1, unmatched: 1 });
  });

  it("breaks a tie with a merchant already matched to the same line", () => {
    const rows = [txn("קולנוע בדיוני", 40), txn("קולנוע בדיוני", 25), txn("חנות ג", 25)];
    const r = matchTruth("2026-10", rows, [{ category: "פנאי ובילויים", subcategory: "קולנוע", components: [40, 25] }]);
    expect(r.truth.map((t) => t.amount)).toEqual([40, 25]);
    expect(r.ambiguous).toBe(0);
  });
});

const truth = (merchant: string, subcategory: string, amount = 50, month = "2026-10"): TruthRow => ({ month, date: `${month}-05`, merchant, amount, kind: "purchase", source: "cal", category: SUPER, subcategory });

describe("eval set", () => {
  const dir = mkdtempSync(join(tmpdir(), "expense-eval-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("keeps the latest 12 months live in the DB and archives older ones, never deleting them", async () => {
    const db = await openDb(":memory:");
    const archived: string[] = [];
    for (let m = 1; m <= ROLLING_MONTHS + 2; m += 1) {
      const month = `20${25 + Math.floor((m - 1) / 12)}-${String(((m - 1) % 12) + 1).padStart(2, "0")}`;
      archived.push(...(await saveEvalMonth(db, month, [truth("סופר", "קניות בסופר", m, month)])).archived);
    }
    expect(await loadEvalSet(db)).toHaveLength(ROLLING_MONTHS);
    expect(archived).toEqual(["2025-01", "2025-02"]);
    expect(Number((await db.execute("SELECT COUNT(*) AS n FROM eval_rows")).rows[0]!["n"])).toBe(ROLLING_MONTHS + 2);
  });

  it("saving a month again replaces it", async () => {
    const db = await openDb(":memory:");
    await saveEvalMonth(db, "2026-10", [truth("א", "קניות בסופר"), truth("ב", "קניות בסופר")]);
    await saveEvalMonth(db, "2026-10", [truth("ג", "קניות בסופר")]);
    expect((await loadEvalSet(db)).map((r) => r.merchant)).toEqual(["ג"]);
  });

  it("migrate:data moves the month files and archive into the DB, and running it twice changes nothing", async () => {
    const files = mkdtempSync(join(tmpdir(), "eval-files-"));
    mkdirSync(join(files, "archive"));
    const line = (month: string) => `${JSON.stringify(truth("סופר", "קניות בסופר", 50, month))}\n`;
    writeFileSync(join(files, "archive", "2025-09.jsonl"), line("2025-09"));
    writeFileSync(join(files, "2026-10.jsonl"), line("2026-10") + line("2026-10"));
    writeFileSync(join(files, "notes.txt"), "not a month");
    const db = await openDb(":memory:");
    for (let i = 0; i < 2; i += 1) {
      expect(await migrateEvalFiles(db, files)).toEqual([
        { month: "2025-09", archived: true, rows: 1 },
        { month: "2026-10", archived: false, rows: 2 },
      ]);
    }
    expect(await loadEvalSet(db)).toHaveLength(2);
  });

  it("label aliases round-trip through the DB; a new name overwrites", async () => {
    const db = await openDb(":memory:");
    await saveAliases(db, new Map([["סופר|פארם ישן", "פארם"], ["פנאי|קפה", "בתי קפה"]]));
    await saveAliases(db, new Map([["סופר|פארם ישן", "רשתות פארם"]]));
    expect(await loadAliases(db)).toEqual(new Map([["סופר|פארם ישן", "רשתות פארם"], ["פנאי|קפה", "בתי קפה"]]));
  });

  it("splits by merchant: no merchant is both an example and a test row", () => {
    const rows = Array.from({ length: 60 }, (_, i) => truth(`חנות ${i % 30}`, "קניות בסופר", i));
    const { train, test } = splitByMerchant(rows);
    const trainM = new Set(train.map((r) => r.merchant));
    expect(test.some((r) => trainM.has(r.merchant))).toBe(false);
    expect(train.length).toBeGreaterThan(0);
    expect(test.length).toBeGreaterThan(0);
  });

  it("gives one example per merchant, and per amount when the owner used two labels", () => {
    const ex = examplesFrom([truth("א", "פארם", 1), truth("א", "פארם", 2), truth("ב", "פארם", 5), truth("ב", "קניות בסופר", 7)]);
    expect(ex.map((e) => [e.merchant, e.amount, e.subcategory])).toEqual([["א", null, "פארם"], ["ב", 5, "פארם"], ["ב", 7, "קניות בסופר"]]);
  });
});

describe("matrix run", () => {
  const taxonomy = taxonomyFromSheets([{ L33: { label: "קניות בסופר" }, N33: { value: 1 }, L34: { label: "פארם" }, N34: { value: 1 } }]);
  const test = [truth("סופר בדיוני", "קניות בסופר"), truth("פארם בדיוני", "פארם"), truth("פארם בדיוני", "פארם"), truth("חנות מסתורית", "פארם", 9)];
  const rung = (model: string, provider: "fake" | "gemini" = "fake") => ({ provider, model, maxRetries: 0, timeoutMs: 1000, backoffMs: 1 });
  const ladders = { categorize: [rung("fake-cheap"), rung("gemini-flash", "gemini")], escalate: [rung("fake-strong")] } as unknown as Record<Step, Ladder>;

  it("scores every configured rung on its own and reports accuracy, acceptance, cost and cache hits", async () => {
    const fake = new BrainProvider({
      "fake-cheap": (m) => (m === "סופר בדיוני" ? { category: SUPER, subcategory: "קניות בסופר", confidence: 0.9 } : { category: SUPER, subcategory: "פארם", confidence: m === "חנות מסתורית" ? 0.5 : 0.9 }),
      "fake-strong": () => ({ category: SUPER, subcategory: "קניות בסופר", confidence: 0.95 }),
    });
    const reports = await runEval({ test, taxonomy, examples: [], providers: { fake }, hardUsd: 1, ladders, steps: ["categorize", "escalate"] });
    expect(reports.map((r) => r.model)).toEqual(["fake-cheap", "fake-strong"]); // gemini not configured: skipped
    const [cheap, strong] = reports;
    expect(cheap).toMatchObject({ pairs: 3, answered: 3, categoryAccuracy: 1, subcategoryAccuracy: 1, failedBatches: 0 });
    expect(cheap!.acceptedShare).toBeCloseTo(2 / 3);
    expect(cheap!.acceptedAccuracy).toBe(1);
    expect(strong!.subcategoryAccuracy).toBeCloseTo(1 / 3);
    expect(cheap!.cacheHitRate).toBeCloseTo(900 / 950);
    expect(cheap!.costUsd).toBeGreaterThan(0);
    expect(fake.calls.every((c) => c.request.effort === "low")).toBe(true);
    expect(formatReport(reports)).toContain("| categorize | fake-cheap | 3 | 100.0% |");
  });

  it("lists every miss for the private error file, confident ones first and marked", async () => {
    const fake = new BrainProvider({
      "fake-cheap": (m) => (m === "חנות מסתורית" ? "skip" : { category: SUPER, subcategory: "קניות בסופר", confidence: m === "פארם בדיוני" ? 0.9 : 0.6 }),
      "fake-strong": () => "skip",
    });
    const [cheap] = await runEval({ test, taxonomy, examples: [], providers: { fake }, hardUsd: 1, ladders, steps: ["categorize"] });
    expect(cheap!.misses).toEqual([
      { merchant: "פארם בדיוני", amount: 50, truth: `${SUPER} / פארם`, answer: `${SUPER} / קניות בסופר`, confidence: 0.9, accepted: true },
      { merchant: "חנות מסתורית", amount: 9, truth: `${SUPER} / פארם`, answer: null, confidence: null, accepted: false },
    ]);
    const text = formatMisses([cheap!]);
    expect(text.indexOf("פארם בדיוני")).toBeLessThan(text.indexOf("חנות מסתורית"));
    expect(text).toContain("| 0.90 ** |");
  });

  it("keeps only the chosen providers' rungs", () => {
    const real = onlyProviders(LADDERS, ["anthropic"]);
    expect(real.categorize.map((r) => r.model)).toEqual(["claude-sonnet-5-5", "claude-haiku-5-5"]);
    expect(real.escalate.map((r) => r.model)).toEqual(["claude-sonnet-5-5", "claude-haiku-5-5"]);
  });

  it("estimates the matrix before any call", () => {
    const e = estimateEval(test, taxonomy, [], ladders, ["categorize", "escalate"]);
    expect(e).toMatchObject({ pairs: 3, calls: 1 });
    expect(e.perRung.map((r) => r.model)).toEqual(["fake-cheap", "gemini-flash", "fake-strong"]);
    expect(e.totalUsd).toBeGreaterThan(0);
    expect(e.totalUsd).toBeLessThan(0.01);
  });
});
