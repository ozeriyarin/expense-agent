import { describe, expect, it } from "vitest";
import { INCOME, SAVINGS, type Ledger } from "../../src/chat/ledger.js";
import { compareMonth } from "../../src/insights/compare.js";
import { answerLine, approvalSummary, budgetStatus, fullReport } from "../../src/insights/text.js";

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
  it("the full report", () => {
    expect(fullReport(oct)).toBe([
      "תקציב · אוקטובר 2026 (לעומת ספטמבר 2026 וממוצע של 2 חודשים)",
      "הוצאות:",
      `• ${FOOD}: 1,250 ₪ מתוך 1,000 ₪ · חריגה של 250 ₪ (125%)`,
      "  לעומת חודש קודם −250 ₪ · לעומת הממוצע −100 ₪",
      "  ↳ ירקן: 250 ₪ מתוך 200 ₪ · חריגה של 50 ₪ (125%)",
      `• ${FUN}: 450 ₪ מתוך 500 ₪ · נשאר 50 ₪ (90%)`,
      "  לעומת חודש קודם +250 ₪ · לעומת הממוצע +200 ₪",
      "חסכונות: 300 ₪ מתוך יעד 600 ₪ · חסר 300 ₪ ליעד · לעומת חודש קודם −500 ₪ · לעומת הממוצע −350 ₪",
      "הכנסות: 9,300 ₪ · לעומת חודש קודם −300 ₪ · לעומת הממוצע 0 ₪",
      "• בונוס −600 ₪, משכורת +300 ₪",
      "השינויים הגדולים בהוצאות: קניות בסופר −500 ₪, ירקן +250 ₪, מסעדות +250 ₪",
    ].join("\n"));
  });

  it("savings read as a target, expenses as a limit", () => {
    expect(budgetStatus(block(SAVINGS))).toBe("חסר 300 ₪ ליעד");
    expect(budgetStatus({ ...block(SAVINGS), diff: 100 })).toBe("מעל היעד ב-100 ₪");
    expect(budgetStatus(block(FUN))).toBe("נשאר 50 ₪");
    expect(budgetStatus(block(INCOME))).toBeNull();
  });

  it("one line under an answer", () => {
    expect(answerLine(block(FOOD))).toBe("תקציב 1,000 ₪ · חריגה של 250 ₪");
    expect(answerLine(block(SAVINGS))).toBe("יעד 600 ₪ · חסר 300 ₪ ליעד");
    expect(answerLine(block(INCOME))).toBe("לעומת חודש קודם −300 ₪ · לעומת הממוצע 0 ₪");
    expect(answerLine(compareMonth(ledger, [], "2026-10").blocks.find((b) => b.category === FOOD)!)).toBeNull();
  });

  it("the summary after ✓", () => {
    expect(approvalSummary(oct)).toBe([
      "סיכום · אוקטובר 2026 (לעומת ספטמבר 2026 וממוצע של 2 חודשים)",
      "חריגות: סופר, מזון ופארם +250 ₪ (125%), ירקן +50 ₪ (125%)",
      "חסכונות: חסר 300 ₪ ליעד",
      "הכנסות: 9,300 ₪ · לעומת חודש קודם −300 ₪ · לעומת הממוצע 0 ₪",
      "השינויים הגדולים: קניות בסופר −500 ₪, ירקן +250 ₪, מסעדות +250 ₪",
    ].join("\n"));
  });

  it("no budgets: no budget lines, and the first month says it has nothing to compare", () => {
    const first = compareMonth(ledger, [], "2026-08");
    expect(fullReport(first).split("\n")[0]).toBe("תקציב · אוגוסט 2026 (אין חודש קודם להשוואה)");
    expect(approvalSummary(first)).not.toContain("חריגות");
  });
});

describe("savings labels (review fix 2026-12-08)", () => {
  it("a savings label budget shows in the report and in the summary", () => {
    const withLabel = [...budgets, { category: SAVINGS, subcategory: "חסכון", amount: 400, fromMonth: "2026-09" }];
    const i = compareMonth(ledger, withLabel, "2026-10");
    expect(fullReport(i)).toContain("↳ חסכון: 300 ₪ מתוך");
    expect(approvalSummary(i)).toMatch(/חסכונות:.*חסכון/);
  });
});
