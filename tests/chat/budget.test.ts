import { describe, expect, it } from "vitest";
import { budgetCommand, budgetMenu } from "../../src/chat/budget-menu.js";
import { INCOME, SAVINGS, type Ledger } from "../../src/chat/ledger.js";
import { taxonomyFromSheets } from "../../src/categorize/taxonomy.js";
import { openDb } from "../../src/db/client.js";
import { budgetsFor, setBudget } from "../../src/db/budgets.js";
import { FakeTelegram } from "../../src/telegram/api.js";

// Synthetic labels and amounts only.
const FOOD = "סופר, מזון ופארם";
const taxonomy = taxonomyFromSheets([{ L33: { label: "קניות בסופר" }, N33: { value: 1 } }]);
const ledger: Ledger = new Map([
  ["2026-09", { [FOOD]: { "קניות בסופר": 1500 }, [INCOME]: { "משכורת": 9000 } }],
  ["2026-10", { [FOOD]: { "קניות בסופר": 1250 }, [INCOME]: { "משכורת": 9300 } }],
]);

async function setup(today = "2026-11-20") {
  const db = await openDb(":memory:");
  const tg = new FakeTelegram();
  const events: string[] = [];
  const menu = budgetMenu({ db, tg, taxonomy, today: () => today, ledger, log: (e) => events.push(e) });
  return { db, tg, menu, events };
}

describe("budgetCommand", () => {
  it("reads the bare word and a month name, and leaves anything else to the model", () => {
    expect(budgetCommand("תקציב", "2026-11-20")).toBeNull();
    expect(budgetCommand("תקציב אוקטובר", "2026-11-20")).toBe("2026-10");
    expect(budgetCommand("תקציב בדצמבר", "2026-11-20")).toBe("2025-12"); // a month not started yet is last year's
    expect(budgetCommand("תקציב מרץ 2026", "2026-11-20")).toBe("2026-03");
    expect(budgetCommand("תקציב סופר 3000", "2026-11-20")).toBeUndefined();
    expect(budgetCommand("כמה תקציב", "2026-11-20")).toBeUndefined();
  });
});

describe("budget menu", () => {
  it("the report is for the last closed month once a budget exists; the current month is refused", async () => {
    const { db, tg, menu } = await setup();
    await setBudget(db, { category: FOOD, subcategory: null, amount: 1000, fromMonth: "2026-09", createdBy: "owner" });
    await menu.report(5, null);
    expect(tg.sent[0]!.text).toMatch(/^📊 תקציב · אוקטובר 2026/);
    await menu.report(5, "2026-11");
    expect(tg.sent[1]!.text).toMatch(/רק לחודש שנסגר/);
  });

  it("📋 under the headline sends that month's details (spec v7c R2)", async () => {
    const { db, tg, menu } = await setup();
    await setBudget(db, { category: FOOD, subcategory: null, amount: 1000, fromMonth: "2026-09", createdBy: "owner" });
    await menu.report(5, null);
    expect(tg.sent[0]!.buttons).toEqual([[{ text: "📋 פירוט לפי בלוקים", data: "T:d:2026-10" }]]);
    await menu.onTap("owner", 5, 1, "d", "2026-10");
    expect(tg.sent[1]!.text).toMatch(/^📋 אוקטובר 2026 · לפי בלוקים\n• סופר, מזון ופארם 1,250 ₪ · תקציב 1,000 ₪ 🔴 חריגה 250 ₪/);
  });

  it("📋 under the yearly comparison sends every block (spec v7c R6)", async () => {
    const db = await openDb(":memory:");
    const tg = new FakeTelegram();
    const twoYears: Ledger = new Map([...ledger, ["2025-09", { [FOOD]: { "קניות בסופר": 1000 } }], ["2025-10", { [FOOD]: { "קניות בסופר": 1000 } }]]);
    const menu = budgetMenu({ db, tg, taxonomy, today: () => "2026-11-20", ledger: twoYears, log: () => {} });
    await menu.yearCompare(5, null);
    expect(tg.sent[0]!.text).toMatch(/^📊 השוואה שנתית · 2026 מול 2025\n\(ספטמבר–אוקטובר בשתי השנים\)/);
    expect(tg.sent[0]!.buttons).toEqual([[{ text: "📋 פירוט לפי בלוקים", data: "T:y:2026" }]]);
    await menu.onTap("owner", 5, 1, "y", "2026");
    expect(tg.sent[1]!.text).toContain(`• ${FOOD} 2,750 ₪ מול 2,000 ₪ · 🔴 +38% (🔺 750 ₪)`);
  });

  it("before any budget, \"תקציב\" proposes the average of the closed months; ✏️ one, then ✓ saves all", async () => {
    const { db, tg, menu } = await setup();
    await menu.report(5, null);
    expect(tg.sent[0]!.text).toBe([
      "עוד אין תקציבים. הצעה לפי הממוצע של ספטמבר–אוקטובר 2026, מעוגל לעשרות:",
      "1. הכנסה צפויה: 9,150 ₪", // the expected income, from the same average (spec v7d D1)
      "2. יעד חיסכון: בלי יעד", // no savings in these months, still offered (spec v7d D3)
      `3. ${FOOD}: 1,380 ₪`, // (1500 + 1250) / 2 = 1375, to tens
      "✓ שומר את כולם מאוקטובר 2026 והלאה. ✏️ משנה אחד (0 = בלי תקציב).", // the last closed month (spec v7c R7)
    ].join("\n"));
    expect(tg.sent[0]!.buttons!.flat().map((b) => [b.text, b.data])).toEqual([
      ["✏️ הכנסה צפויה", "T:pe:0"], ["✏️ יעד חיסכון", "T:pe:1"], [`✏️ ${FOOD.slice(0, 13)}…`, "T:pe:2"], ["✓ שמור הכול", "T:pa"], ["✗ בטל", "T:px"],
    ]);
    await menu.onTap("owner", 5, 1, "pe", "2");
    expect(await menu.onText(5, "1200")).toBe(true);
    expect(tg.sent.at(-1)!.text).toContain(`3. ${FOOD}: 1,200 ₪`);
    await menu.onTap("owner", 5, 2, "pa");
    expect(await budgetsFor(db, "2026-10")).toEqual([
      { category: INCOME, subcategory: null, amount: 9150, fromMonth: "2026-10" },
      { category: FOOD, subcategory: null, amount: 1200, fromMonth: "2026-10" },
    ]);
    expect(await budgetsFor(db, "2026-09")).toEqual([]);
    // Then the report, which already compares October against the new budget (spec v7c acceptance 4).
    expect(tg.sent.at(-1)!.text).toMatch(/^📊 תקציב · אוקטובר 2026/);
    expect(tg.sent.at(-1)!.text).toContain(`• ${FOOD} 1,250 ₪ / 1,200 ₪ 🔴 חריגה 50 ₪`);
  });

  it("✗ on the proposal saves nothing, and an explicit month skips the proposal", async () => {
    const { db, tg, menu } = await setup();
    await menu.report(5, null);
    await menu.onTap("owner", 5, 1, "px");
    expect(await budgetsFor(db, "2026-11")).toEqual([]);
    await menu.report(5, "2026-10");
    expect(tg.sent.at(-1)!.text).toMatch(/^📊 תקציב · אוקטובר 2026/);
  });

  it("a budget is saved only after ✓, from the last closed month on (spec v7c R7)", async () => {
    const { db, tg, menu, events } = await setup();
    await menu.askSet(5, { category: FOOD, subcategory: null, amount: 1000 });
    expect(tg.sent[0]!.text).toBe(`תקציב ${FOOD}: 1,000 ₪ לחודש, מאוקטובר 2026 והלאה.\nלשמור?`);
    expect(await budgetsFor(db, "2026-10")).toEqual([]);
    await menu.onTap("owner", 5, 1, "ok");
    expect(await budgetsFor(db, "2026-10")).toEqual([{ category: FOOD, subcategory: null, amount: 1000, fromMonth: "2026-10" }]);
    expect(await budgetsFor(db, "2026-09")).toEqual([]);
    expect(tg.edits[0]!.text).toMatch(/^נשמר ✓/);
    expect(events).toEqual(["budget.set"]);
  });

  it("once a budget exists, a change starts at the current month, so a closed month keeps its budget", async () => {
    const { db, tg, menu } = await setup();
    await setBudget(db, { category: FOOD, subcategory: null, amount: 1000, fromMonth: "2026-10", createdBy: "owner" });
    await menu.askSet(5, { category: FOOD, subcategory: null, amount: 1500 });
    expect(tg.sent[0]!.text).toBe(`תקציב ${FOOD}: 1,500 ₪ לחודש, מנובמבר 2026 והלאה.\nלשמור?`);
    await menu.onTap("owner", 5, 1, "ok");
    expect(await budgetsFor(db, "2026-10")).toEqual([{ category: FOOD, subcategory: null, amount: 1000, fromMonth: "2026-10" }]);
    expect(await budgetsFor(db, "2026-11")).toEqual([{ category: FOOD, subcategory: null, amount: 1500, fromMonth: "2026-11" }]);
  });

  it("a line that never had a budget starts at the last closed month, even when other budgets exist (spec v7d D5)", async () => {
    const { db, tg, menu } = await setup();
    await setBudget(db, { category: FOOD, subcategory: null, amount: 1000, fromMonth: "2026-10", createdBy: "owner" });
    await menu.askSet(5, { category: SAVINGS, subcategory: null, amount: 500 });
    expect(tg.sent[0]!.text).toMatch(/מאוקטובר 2026 והלאה/);
    await menu.onTap("owner", 5, 1, "ok");
    expect((await budgetsFor(db, "2026-10")).find((b) => b.category === SAVINGS)?.fromMonth).toBe("2026-10");
  });

  it("✓ saves from the month the draft named, even if this line got a budget in between", async () => {
    const { db, menu } = await setup();
    await menu.askSet(5, { category: FOOD, subcategory: null, amount: 1000 }); // no budgets yet: from October
    await setBudget(db, { category: FOOD, subcategory: null, amount: 900, fromMonth: "2026-11", createdBy: "owner" });
    await menu.onTap("owner", 5, 1, "ok");
    const rows = await db.execute("SELECT from_month FROM budgets WHERE amount = 1000");
    expect(rows.rows.map((r) => String(r["from_month"]))).toEqual(["2026-10"]);
  });

  it("✏️ then a number changes the amount; ✗ saves nothing", async () => {
    const { db, tg, menu } = await setup();
    await menu.askSet(5, { category: SAVINGS, subcategory: null, amount: 500 });
    await menu.onTap("owner", 5, 1, "ed");
    expect(await menu.onText(5, "750")).toBe(true);
    expect(tg.sent.at(-1)!.text).toMatch(/^יעד חיסכון השקעות וחסכונות: 750 ₪/);
    await menu.onTap("owner", 5, 2, "x");
    expect(await budgetsFor(db, "2026-11")).toEqual([]);
    expect(await menu.onText(5, "750")).toBe(false); // no wait any more: a normal message
  });

  it("refuses an income label, an unknown block or label, and a missing amount", async () => {
    const { tg, menu } = await setup();
    await menu.askSet(5, { category: INCOME, subcategory: "משכורת", amount: 100 });
    await menu.askSet(5, { category: "בלוק שלא קיים", subcategory: null, amount: 100 });
    await menu.askSet(5, { category: FOOD, subcategory: "שורה שלא קיימת", amount: 100 });
    await menu.askSet(5, { category: FOOD, subcategory: null, amount: null });
    expect(tg.sent.map((s) => s.text.slice(0, 12))).toEqual(["להכנסות קובע", "לאיזה בלוק? ", "לא מצאתי את ", "לא הבנתי את "]);
  });

  it("an expected income is a draft like any budget, saved after ✓ (spec v7d D1)", async () => {
    const { db, tg, menu } = await setup();
    await menu.askSet(5, { category: INCOME, subcategory: null, amount: 9000 });
    expect(tg.sent[0]!.text).toBe("הכנסה צפויה: 9,000 ₪ לחודש, מאוקטובר 2026 והלאה.\nלשמור?");
    await menu.onTap("owner", 5, 1, "ok");
    expect(await budgetsFor(db, "2026-10")).toEqual([{ category: INCOME, subcategory: null, amount: 9000, fromMonth: "2026-10" }]);
    expect(tg.edits[0]!.text).toBe("נשמר ✓ הכנסה צפויה: 9,000 ₪ לחודש.");
  });
});
