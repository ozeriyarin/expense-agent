import { describe, expect, it } from "vitest";
import { INCOME, SAVINGS, type Ledger } from "../../src/chat/ledger.js";
import { compareMonth } from "../../src/insights/compare.js";
import { answerLine, approvalSummary, budgetBadge, detailsReport, headlineReport } from "../../src/insights/text.js";

// Synthetic book: invented amounts only.
const FOOD = "סופר, מזון ופארם";
const FUN = "פנאי ובילויים";
const ledger: Ledger = new Map([
  ["2026-08", { [FOOD]: { "קניות בסופר": 1200 }, [FUN]: { "מסעדות": 300 }, [INCOME]: { "משכורת": 9000 }, [SAVINGS]: { "חסכון": 500 } }],
  ["2026-09", { [FOOD]: { "קניות בסופר": 1500 }, [FUN]: { "מסעדות": 200 }, [INCOME]: { "משכורת": 9000, "בונוס": 600 }, [SAVINGS]: { "חסכון": 800 } }],
  ["2026-10", { [FOOD]: { "קניות בסופר": 1000, "ירקן": 250 }, [FUN]: { "מסעדות": 450 }, [INCOME]: { "משכורת": 9300 }, [SAVINGS]: { "חסכון": 300 } }],
]);
const budgets = [
  { category: FOOD, subcategory: null, amount: 1000, fromMonth: "2026-09" },
  { category: FOOD, subcategory: "ירקן", amount: 200, fromMonth: "2026-09" },
  { category: FUN, subcategory: null, amount: 500, fromMonth: "2026-09" },
  { category: SAVINGS, subcategory: null, amount: 600, fromMonth: "2026-09" },
];
const oct = compareMonth(ledger, budgets, "2026-10");
const block = (c: string) => oct.blocks.find((b) => b.category === c)!;

describe("budget texts", () => {
  it("the headline (spec v7c R1): totals vs the average, what moved, budgets over first", () => {
    // Expenses 1,700 vs the August-September average 1,600 (+6%); balance 9,300 − 300 − 1,700.
    expect(headlineReport(oct)).toBe([
      "📊 תקציב · אוקטובר 2026",
      "(השוואה לממוצע אוגוסט–ספטמבר 2026)",
      "הוצאות: 1,700 ₪ 🔴 +6% מהממוצע",
      "הכנסות: 9,300 ₪ 0% מהממוצע",
      "חסכונות: 300 ₪ · יעד 600 ₪ 🟠 חסר 300 ₪ ליעד",
      "מאזן: +7,300 ₪ 🟢",
      "",
      "🔺 עלו הכי הרבה:",
      `• ${FUN} 450 ₪ (🔺 200 ₪)`,
      "🔻 ירדו:",
      `• ${FOOD} 1,250 ₪ (🔻 100 ₪)`,
      "",
      "🎯 תקציב:",
      `• ${FOOD} 1,250 ₪ / 1,000 ₪ 🔴 חריגה 250 ₪`,
      "• ירקן 250 ₪ / 200 ₪ 🔴 חריגה 50 ₪",
      `• ${FUN} 450 ₪ / 500 ₪ 🟢 נשאר 50 ₪`,
    ].join("\n"));
  });

  it("with budgets given, the headline ends with the left to plan (spec v7d D2)", () => {
    const lines = headlineReport(oct, "תקציב", { income: 9000, savings: 600, expenses: 1500, left: 6900 }).split("\n");
    expect(lines.slice(-2)).toEqual([`• ${FUN} 450 ₪ / 500 ₪ 🟢 נשאר 50 ₪`, "💰 נשאר לחלוקה: 6,900 ₪"]);
  });

  it("savings show in the headline at 0 ₪ with no target (spec v7d D3)", () => {
    const none: Ledger = new Map([...ledger].map(([m, t]) => [m, { ...t, [SAVINGS]: {} }]));
    expect(headlineReport(compareMonth(none, [], "2026-10")).split("\n")).toContain("חסכונות: 0 ₪ 🟠");
  });

  it("with an expected income, the headline's income line compares to it (spec v7d D6)", () => {
    const withIncome = (amount: number) =>
      headlineReport(compareMonth(ledger, [...budgets, { category: INCOME, subcategory: null, amount, fromMonth: "2026-09" }], "2026-10")).split("\n")[3];
    expect(withIncome(9000)).toBe("הכנסות: 9,300 ₪ · צפוי 9,000 ₪ 🟢 מעל ב-300 ₪ · 0% מהממוצע");
    expect(withIncome(10000)).toBe("הכנסות: 9,300 ₪ · צפוי 10,000 ₪ 🔴 חסר 700 ₪ · 0% מהממוצע");
    expect(budgetBadge(compareMonth(ledger, [{ category: INCOME, subcategory: null, amount: 9300, fromMonth: "2026-09" }], "2026-10").blocks.find((b) => b.category === INCOME)!)).toBe("🟢 בדיוק כצפוי");
  });

  it("the 📋 details (spec v7c R2): one block per line with average, last month and last year", () => {
    expect(detailsReport(oct)).toBe([
      "📋 אוקטובר 2026 · לפי בלוקים",
      `• ${FOOD} 1,250 ₪ · תקציב 1,000 ₪ 🔴 חריגה 250 ₪`,
      "   ממוצע 🔻 100 ₪ · חודש קודם 🔻 250 ₪",
      "   ↳ ירקן 250 ₪ / 200 ₪ 🔴 חריגה 50 ₪",
      `• ${FUN} 450 ₪ · תקציב 500 ₪ 🟢 נשאר 50 ₪`,
      "   ממוצע 🔺 200 ₪ · חודש קודם 🔺 250 ₪",
      `🟠 ${SAVINGS} 300 ₪ · יעד 600 ₪ חסר 300 ₪ ליעד`,
      "   ממוצע 🔻 350 ₪ · חודש קודם 🔻 500 ₪",
      `💰 ${INCOME} 9,300 ₪`,
      "   ממוצע ללא שינוי · חודש קודם 🔻 300 ₪",
      "   מול חודש קודם: בונוס 🔻 600 ₪, משכורת 🔺 300 ₪",
      "",
      "השורות שזזו הכי הרבה מול חודש קודם: קניות בסופר 🔻 500 ₪, ירקן 🔺 250 ₪, מסעדות 🔺 250 ₪",
    ].join("\n"));
  });

  it("no agorot and no ISO dates in the headline or the details (spec v7c acceptance 3)", () => {
    const odd = compareMonth(new Map([...ledger, ["2026-11", { [FOOD]: { "קניות בסופר": 1234.56 } }]]), budgets, "2026-11");
    for (const t of [headlineReport(odd), detailsReport(odd)]) {
      expect(t).not.toMatch(/\d\.\d{1,2} ₪/);
      expect(t).not.toMatch(/\d{4}-\d{2}/);
    }
  });

  it("savings read as a target, expenses as a limit", () => {
    expect(budgetBadge(block(SAVINGS))).toBe("🟠 חסר 300 ₪ ליעד");
    expect(budgetBadge({ ...block(SAVINGS), diff: 100 })).toBe("🟠 מעל היעד ב-100 ₪");
    expect(budgetBadge(block(FUN))).toBe("🟢 נשאר 50 ₪");
    expect(budgetBadge(block(INCOME))).toBeNull();
  });

  it("one line under an answer (spec v7c R5): the average first, then the budget", () => {
    expect(answerLine(block(FOOD))).toBe("מול הממוצע 🔻 100 ₪ 🟢 · תקציב 1,000 ₪ 🔴 חריגה 250 ₪");
    expect(answerLine(block(SAVINGS))).toBe("מול הממוצע 🔻 350 ₪ · יעד 600 ₪ 🟠 חסר 300 ₪ ליעד");
    expect(answerLine(block(INCOME))).toBe("מול הממוצע ללא שינוי · מול חודש קודם 🔻 300 ₪");
    expect(answerLine(compareMonth(ledger, [], "2026-10").blocks.find((b) => b.category === FOOD)!)).toBe("מול הממוצע 🔻 100 ₪ 🟢");
    expect(answerLine(compareMonth(ledger, [], "2026-08").blocks.find((b) => b.category === FOOD)!)).toBeNull(); // nothing to compare
  });

  it("the summary after ✓ is the headline, titled as a summary, with the way to the details (spec v7c R6)", () => {
    expect(approvalSummary(oct)).toBe(`${headlineReport(oct).replace("📊 תקציב", "📊 סיכום")}\n\nלפירוט לפי בלוקים: "תקציב אוקטובר"`);
  });

  it("no budgets: no budget lines, and the first month says it has nothing to compare", () => {
    const first = compareMonth(ledger, [], "2026-08");
    expect(headlineReport(first).split("\n").slice(0, 3)).toEqual(["📊 תקציב · אוגוסט 2026", "(אין חודשים קודמים להשוואה)", "הוצאות: 1,500 ₪"]);
    expect(headlineReport(first)).not.toContain("🎯");
    expect(approvalSummary(first)).not.toContain("🎯");
  });
});

describe("savings labels (review fix 2026-12-08)", () => {
  it("a savings label budget shows in the report and in the summary", () => {
    const withLabel = [...budgets, { category: SAVINGS, subcategory: "חסכון", amount: 400, fromMonth: "2026-09" }];
    const i = compareMonth(ledger, withLabel, "2026-10");
    expect(detailsReport(i)).toContain("↳ חסכון 300 ₪ / 400 ₪ 🟠 חסר 100 ₪ ליעד");
    expect(headlineReport(i)).toContain("• חסכון 300 ₪ / 400 ₪ 🟠 חסר 100 ₪ ליעד");
    expect(approvalSummary(i)).toContain("• חסכון 300 ₪ / 400 ₪ 🟠 חסר 100 ₪ ליעד");
  });
});
