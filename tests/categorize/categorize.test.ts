import { describe, expect, it } from "vitest";
import { labelForWords } from "../../src/categorize/taxonomy.js";
import { alwaysAsk, categorize, matchRule, parseRules, serializeRules, taxonomyFromSheets, type CatRow, type Rule } from "../../src/categorize/index.js";
import { SYSTEM, cachedBlock, outputSchema } from "../../src/categorize/prompt.js";
import { createCore, type Ladder, type Step } from "../../src/core/index.js";
import { BrainProvider, type Answer, type Brain } from "../fixtures/brain-provider.js";
import { openDb } from "../../src/db/client.js";
import { loadUncategorized, saveCategorized, saveCategoryQuestions } from "../../src/db/categorize.js";
import { answerQuestion, listOpenQuestions } from "../../src/db/questions.js";

// Synthetic merchants and labels only; no real values.
const taxonomy = taxonomyFromSheets([
  {
    L33: { label: "קניות בסופר" }, N33: { value: 120 },
    L34: { label: "פארם" }, N34: { value: 0 },
    L35: { label: "רשמו הוצאה בלחיצה" }, N35: { value: 5 },
    P33: { label: "קולנוע" }, R33: { value: 40 },
  },
  { L34: { label: "פארם" }, N34: { value: 30 }, D15: { label: "משכורת" }, F15: { value: 9000 } },
]);

function setup(brains: Record<string, Brain>) {
  const provider = new BrainProvider(brains);
  const rung = (model: string) => ({ provider: "fake" as const, model, maxRetries: 0, timeoutMs: 1000, backoffMs: 1 });
  const cheap: Ladder = [rung("fake-cheap")];
  const strong: Ladder = [rung("fake-strong")];
  const ladders: Record<Step, Ladder> = { guard: cheap, categorize: cheap, escalate: strong, ask: strong, report: strong };
  const core = createCore({ providers: { fake: provider }, budget: { softUsd: 2, hardUsd: 3 }, ladders });
  return { provider, core };
}

const row = (id: number, merchant: string, amount = 50): CatRow => ({ id, txnHash: `h${id}`, date: "2026-10-05", merchant, amount, kind: "purchase", source: "cal" });
const sure = (subcategory: string, category = "סופר, מזון ופארם"): Answer => ({ category, subcategory, confidence: 0.95 });

describe("taxonomy", () => {
  it("keeps labels with a non-zero value in any month, never template placeholders", () => {
    expect(taxonomy["סופר, מזון ופארם"]).toEqual(["פארם", "קניות בסופר"]);
    expect(taxonomy["פנאי ובילויים"]).toEqual(["קולנוע"]);
    expect(taxonomy["הכנסות"]).toEqual(["משכורת"]);
    expect(taxonomy["דיור"]).toEqual([]);
  });
});

describe("label aliases", () => {
  it("reads a renamed label under the owner's current name", async () => {
    const { parseAliases } = await import("../../src/categorize/taxonomy.js");
    const aliases = parseAliases([["category", "from", "to"], ["סופר, מזון ופארם", "פארם ישן", "פארם"]]);
    const t = taxonomyFromSheets([{ L33: { label: "פארם ישן" }, N33: { value: 1 }, L34: { label: "פארם" }, N34: { value: 2 } }], aliases);
    expect(t["סופר, מזון ופארם"]).toEqual(["פארם"]);
    expect(() => parseAliases([["a", "b"]])).toThrow(/header/);
  });
});

describe("merchant map", () => {
  const rules: Rule[] = [
    { pattern: "סופר בדיוני", amount: null, txnHash: null, category: "סופר, מזון ופארם", subcategory: "קניות בסופר", note: "" },
    { pattern: "שובר בדיוני", amount: 77, txnHash: null, category: "סופר, מזון ופארם", subcategory: "קניות בסופר", note: "voucher" },
    { pattern: "שובר בדיוני", amount: null, txnHash: null, category: "פנאי ובילויים", subcategory: "קולנוע", note: "" },
    { pattern: "", amount: null, txnHash: "h9", category: "פנאי ובילויים", subcategory: "קולנוע", note: "one row" },
    { pattern: "העברה פנימית", amount: null, txnHash: null, category: "", subcategory: "", note: "ignored" },
  ];

  it("picks the transaction rule, then merchant + amount, then the merchant alone", () => {
    expect(matchRule(rules, { merchant: "סופר בדיוני", amount: 5, txnHash: "h9" })?.note).toBe("one row");
    expect(matchRule(rules, { merchant: "שובר בדיוני בעמ", amount: 77, txnHash: "x" })?.subcategory).toBe("קניות בסופר");
    expect(matchRule(rules, { merchant: "שובר בדיוני בעמ", amount: 78, txnHash: "x" })?.subcategory).toBe("קולנוע");
    expect(matchRule(rules, { merchant: "חנות אחרת", amount: 1, txnHash: "x" })).toBeNull();
  });

  it("a pattern matches only where a word ends: a longer word is a different merchant", () => {
    const short: Rule[] = [{ pattern: "קופה", amount: null, txnHash: null, category: "ביטוח ובריאות", subcategory: "קופה", note: "" }];
    expect(matchRule(short, { merchant: "קופה", amount: 5, txnHash: "x" })).not.toBeNull();
    expect(matchRule(short, { merchant: "בית מרקחת קופה מרכז", amount: 5, txnHash: "x" })).not.toBeNull();
    expect(matchRule(short, { merchant: "בקופה", amount: 5, txnHash: "x" })).not.toBeNull(); // a Hebrew prefix still matches
    expect(matchRule(short, { merchant: "עיר-קופהים", amount: 5, txnHash: "x" })).toBeNull();
    expect(matchRule(short, { merchant: "קופהים וגם קופה", amount: 5, txnHash: "x" })).not.toBeNull(); // a later whole word counts
  });

  it("applies a merchant rule without an amount only in its own direction", () => {
    const both: Rule[] = [...rules, { pattern: "מעסיק בדיוני", amount: null, txnHash: null, category: "הכנסות", subcategory: "משכורת", note: "" }];
    expect(matchRule(both, { merchant: "סופר בדיוני", amount: -30, txnHash: "x" })).toBeNull();
    expect(matchRule(both, { merchant: "מעסיק בדיוני", amount: -900, txnHash: "x" })?.subcategory).toBe("משכורת");
    expect(matchRule(both, { merchant: "מעסיק בדיוני", amount: 900, txnHash: "x" })).toBeNull();
    expect(matchRule(both, { merchant: "העברה פנימית", amount: -5, txnHash: "x" })?.note).toBe("ignored");
  });

  it("round-trips the CSV with quotes and reads the legacy four-column header", () => {
    const withComma = [...rules, { ...rules[0]!, note: 'a, "quoted" note' }];
    expect(parseRules(serializeRules(withComma))).toEqual(withComma);
    const legacy = parseRules("merchant_pattern,category,subcategory,note\nסופר בדיוני,סופר, מזון ופארם,x\n".replace("סופר, מזון ופארם", '"סופר, מזון ופארם"'));
    expect(legacy[0]).toMatchObject({ pattern: "סופר בדיוני", amount: null, txnHash: null, category: "סופר, מזון ופארם", subcategory: "x" });
  });

  it("rejects an unknown header", () => {
    expect(() => parseRules("a,b\n1,2\n")).toThrow(/unknown header/);
  });
});

describe("prompt", () => {
  it("keeps the cached prefix byte-identical whatever the example order", () => {
    const a = [{ merchant: "ב", amount: null, category: "x", subcategory: "y" }, { merchant: "א", amount: 3, category: "x", subcategory: "y" }];
    expect(cachedBlock(taxonomy, a)).toBe(cachedBlock(taxonomy, [...a].reverse()));
    expect(SYSTEM).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it("restricts the category to the 12 blocks", () => {
    expect(() => outputSchema.parse({ rows: [{ id: "r1", category: "לא קיים", subcategory: "x", isNewLabel: false, confidence: 1 }] })).toThrow();
  });
});

describe("categorize pipeline", () => {
  const rules: Rule[] = [{ pattern: "סופר בדיוני", amount: null, txnHash: null, category: "סופר, מזון ופארם", subcategory: "קניות בסופר", note: "" }];

  it("uses rules first, sends each (merchant, amount) once, escalates the unsure and asks about the rest", async () => {
    const { provider, core } = setup({
      "fake-cheap": (m) => (m === "פארם בדיוני" ? sure("פארם") : m === "קולנוע בדיוני" ? { ...sure("קולנוע", "פנאי ובילויים"), confidence: 0.5 } : { ...sure("פארם"), confidence: 0.3 }),
      "fake-strong": (m) => (m === "קולנוע בדיוני" ? sure("קולנוע", "פנאי ובילויים") : { category: "אחרות/חריגות", subcategory: "תווית חדשה", isNewLabel: true, confidence: 0.9 }),
    });
    const saved: number[][] = [];
    const rows = [row(1, "סופר בדיוני"), row(2, "פארם בדיוני"), row(3, "פארם בדיוני"), row(4, "קולנוע בדיוני"), row(5, "חנות מסתורית"), row(6, "משהו", 0)];
    const r = await categorize(rows, { core, taxonomy, rules, examples: [{ merchant: "פארם בדיוני", amount: null, category: "סופר, מזון ופארם", subcategory: "פארם" }], escalate: true, save: async (c) => { saved.push(c.map((x) => x.id)); } });

    expect(r.categorized.map((c) => [c.id, c.subcategory, c.by])).toEqual([[1, "קניות בסופר", "rule"], [2, "פארם", "model"], [3, "פארם", "model"], [4, "קולנוע", "escalated"]]);
    expect(r.questions).toEqual([{ id: 5, guess: { category: "אחרות/חריגות", subcategory: "תווית חדשה", isNewLabel: true, confidence: 0.9 } }]);
    expect(r.newMerchants).toEqual(["חנות מסתורית", "קולנוע בדיוני"]);
    expect(saved).toEqual([[1], [2, 3], [4]]);
    // One cheap call for 3 unique pairs, one strong call for the 2 unsure; effort low, schema and cached prefix set.
    expect(provider.calls.map((c) => c.model)).toEqual(["fake-cheap", "fake-strong"]);
    expect(provider.calls[0]!.request.user.split("\n")).toHaveLength(3);
    expect(provider.calls.every((c) => c.request.effort === "low" && c.request.system === SYSTEM && c.request.cached === provider.calls[0]!.request.cached)).toBe(true);
    expect(r.modelCalls).toBe(2);
  });

  it("adds similar-merchant hints to new merchants only, and goes on without them when the lookup fails (spec v10 E3a)", async () => {
    const { provider, core } = setup({ "fake-cheap": () => sure("פארם") });
    const examples = [{ merchant: "ידוע", amount: null, category: "סופר, מזון ופארם", subcategory: "פארם" }];
    const asked: string[] = [];
    await categorize([row(1, "חדש 12"), row(2, "ידוע"), row(3, "החזר", -20)], {
      core, taxonomy, rules: [], examples, save: async () => {},
      hints: async (q) => { asked.push(...q.map((x) => `${x.merchant}:${x.direction}`)); return new Map([["חדש12\u0000out", ["חדש 7 -> סופר, מזון ופארם / פארם"]]]); },
    });
    expect(asked).toEqual(["חדש 12:out", "החזר:in"]);
    const lines = provider.calls[0]!.request.user.split("\n").map((l) => JSON.parse(l) as { merchant: string; similar?: string[] });
    expect(lines.map((l) => [l.merchant, l.similar])).toEqual([["חדש 12", ["חדש 7 -> סופר, מזון ופארם / פארם"]], ["ידוע", undefined], ["החזר", undefined]]);

    const failing = setup({ "fake-cheap": () => sure("פארם") });
    const logged: string[] = [];
    const r = await categorize([row(1, "חדש 12")], { core: failing.core, taxonomy, rules: [], examples: [], save: async () => {}, log: (l) => logged.push(l), hints: async () => { throw new Error("down"); } });
    expect(r.categorized.map((c) => c.id)).toEqual([1]);
    expect(logged).toEqual(["similar merchants failed, no hints: Error: down"]);
  });

  it("by default makes one pass and asks about the unsure, with the guess offered first", async () => {
    const { provider, core } = setup({ "fake-cheap": (m) => (m === "ודאי" ? sure("פארם") : { ...sure("פארם"), confidence: 0.4 }), "fake-strong": () => sure("פארם") });
    const r = await categorize([row(1, "ודאי"), row(2, "לא ודאי")], { core, taxonomy, rules: [], examples: [], save: async () => {} });
    expect(provider.calls.map((c) => c.model)).toEqual(["fake-cheap"]);
    expect(r.categorized.map((c) => c.id)).toEqual([1]);
    expect(r.questions).toEqual([{ id: 2, guess: { ...sure("פארם"), isNewLabel: false, confidence: 0.4 } }]);
  });

  it("always asks about Bit, PayBox, cheques and transfers unless a rule covers them, even when the model is sure", async () => {
    expect(alwaysAsk({ merchant: "העברה ב BIT בנק", kind: "purchase" })).toBe(true);
    expect(alwaysAsk({ merchant: "PAYBOX", kind: "purchase" })).toBe(true);
    expect(alwaysAsk({ merchant: "שיק", kind: "check" })).toBe(true);
    expect(alwaysAsk({ merchant: "ORBITAL STORE", kind: "purchase" })).toBe(false);
    expect(alwaysAsk({ merchant: "ביטוח בדיוני", kind: "direct_debit" })).toBe(false);

    const { provider, core } = setup({ "fake-cheap": () => sure("פארם"), "fake-strong": () => sure("פארם") });
    const bitRule: Rule = { pattern: "BIT", amount: 33, txnHash: null, category: "סופר, מזון ופארם", subcategory: "פארם", note: "" };
    const r = await categorize([row(1, "העברה ב BIT בנק", 33), row(2, "העברה ב BIT בנק", 44)], { core, taxonomy, rules: [bitRule], examples: [], escalate: true, save: async () => {} });
    expect(r.categorized.map((c) => [c.id, c.by])).toEqual([[1, "rule"]]);
    expect(r.questions.map((q) => q.id)).toEqual([2]);
    expect(provider.calls.map((c) => c.model)).toEqual(["fake-cheap"]); // never escalated
  });

  it("treats a missing answer or an unknown label as unsure", async () => {
    const { core } = setup({ "fake-cheap": (m) => (m === "א" ? "skip" : sure("לא ברשימה")), "fake-strong": () => "skip" });
    const r = await categorize([row(1, "א"), row(2, "ב")], { core, taxonomy, rules: [], examples: [], save: async () => {} });
    expect(r.categorized).toEqual([]);
    expect(r.questions).toEqual([{ id: 1, guess: null }, { id: 2, guess: { ...sure("לא ברשימה"), isNewLabel: false } }]);
  });

  it("runs batches of 20 in parallel and leaves a failed batch pending for the next run", async () => {
    const { provider, core } = setup({ "fake-cheap": () => sure("פארם"), "fake-strong": () => sure("פארם") });
    const rows = Array.from({ length: 45 }, (_, i) => row(i + 1, `חנות ${i}`));
    const r = await categorize(rows, { core, taxonomy, rules: [], examples: [], save: async () => {} });
    expect(provider.calls).toHaveLength(3);
    expect(r.categorized).toHaveLength(45);

    const broken = setup({ "fake-cheap": () => sure("פארם"), "fake-strong": () => sure("פארם") });
    broken.provider.failModel = "fake-cheap";
    const r2 = await categorize(rows.slice(0, 3), { core: broken.core, taxonomy, rules: [], examples: [], save: async () => {} });
    expect(r2.pending).toEqual([1, 2, 3]);
    expect(r2.questions).toEqual([]);
  });

  it("resumes through the DB: saved rows are skipped, questions are answered by the owner", async () => {
    const db = await openDb(":memory:");
    for (const [i, m] of ["פארם בדיוני", "חנות מסתורית"].entries()) {
      await db.execute({ sql: "INSERT INTO transactions (txn_hash, source, account, date, merchant, amount, currency, kind) VALUES (?, 'cal', '0000', '2026-10-05', ?, 50, 'ILS', 'purchase')", args: [`h${i}`, m] });
    }
    const { core } = setup({ "fake-cheap": (m) => (m === "פארם בדיוני" ? sure("פארם") : { ...sure("פארם"), confidence: 0.2 }), "fake-strong": () => ({ ...sure("פארם"), confidence: 0.4 }) });
    const r = await categorize(await loadUncategorized(db), { core, taxonomy, rules: [], examples: [], save: (c) => saveCategorized(db, c) });
    await saveCategoryQuestions(db, r.questions);
    expect(await loadUncategorized(db)).toEqual([]);

    const [q] = await listOpenQuestions(db);
    expect(q!.options).toEqual(["סופר, מזון ופארם / פארם", "other"]);
    await answerQuestion(db, q!.id, "סופר, מזון ופארם / פארם");
    const rowsAfter = await db.execute("SELECT categorized_by FROM transactions ORDER BY id");
    expect(rowsAfter.rows.map((x) => x["categorized_by"])).toEqual(["model", "owner"]);
  });
});

describe("labelForWords", () => {
  const tax = { "בלוק א": ["קניות בסופר", "תפזורת חנות", ""], "בלוק ב": ["סופר שכונתי", "קפה ומאפה"] };
  it("finds the one label holding the word, a Hebrew prefix allowed", () => {
    expect(labelForWords(tax, "בלוק א", "סופר")).toEqual({ category: "בלוק א", subcategory: "קניות בסופר" });
  });
  it("searches every block when none is named, and gives up on several hits", () => {
    expect(labelForWords(tax, null, "סופר")).toBeNull();
    expect(labelForWords(tax, null, "מאפה")).toEqual({ category: "בלוק ב", subcategory: "קפה ומאפה" });
  });
  it("never matches inside a word or on a short word", () => {
    expect(labelForWords(tax, "בלוק א", "פזורת")).toBeNull();
    expect(labelForWords(tax, null, "פז")).toBeNull();
    expect(labelForWords(tax, null, "שופרסל")).toBeNull();
  });
});
