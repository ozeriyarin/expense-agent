import { describe, expect, it } from "vitest";
import { yearCommand } from "../../src/chat/budget-menu.js";
import { INCOME, SAVINGS, sum, type Ledger } from "../../src/chat/ledger.js";
import { compareMonth, compareYears, samePeriodLastYear } from "../../src/insights/compare.js";
import { answerLine, detailsReport, periodLine, yearDetails, yearReport } from "../../src/insights/text.js";

// Synthetic two-year book: invented amounts only.
const FOOD = "סופר, מזון ופארם";
const FUN = "פנאי ובילויים";
const month = (food: number, fun: number, salary: number, saved: number) =>
  ({ [FOOD]: { "קניות בסופר": food }, [FUN]: { "מסעדות": fun }, [INCOME]: { "משכורת": salary }, [SAVINGS]: { "חסכון": saved } });
const ledger: Ledger = new Map([
  ["2025-01", month(1000, 200, 9000, 500)],
  ["2025-02", month(1100, 300, 9000, 500)],
  ["2025-03", month(1200, 100, 9000, 500)],
  ["2026-01", month(1300, 250, 9500, 600)],
  ["2026-02", month(1000, 300, 9500, 600)],
  ["2026-03", month(1500, 50, 9500, 600)], // the current month on "today" below: never compared
]);
const today = "2026-03-15";

describe("A: same month last year", () => {
  it("every monthly line carries the change vs the same month a year earlier", () => {
    const feb = compareMonth(ledger, [], "2026-02");
    expect(feb.lastYearMonth).toBe("2025-02");
    expect(feb.blocks.find((b) => b.category === FOOD)).toMatchObject({ actual: 1000, lastYear: 1100, vsLastYear: -100 });
    expect(compareMonth(ledger, [], "2025-02").lastYearMonth).toBeNull();
  });

  it("the report and the one-month line say it", () => {
    const feb = compareMonth(ledger, [{ category: FOOD, subcategory: null, amount: 1200, fromMonth: "2026-01" }], "2026-02");
    expect(detailsReport(feb)).toContain("אשתקד 🔻 100 ₪");
    expect(answerLine(feb.blocks.find((b) => b.category === FOOD)!)).toBe("מול הממוצע 🔻 200 ₪ 🟢 · מול אשתקד 🔻 100 ₪ · תקציב 1,200 ₪ 🟢 נשאר 200 ₪");
    expect(answerLine(feb.blocks.find((b) => b.category === FUN)!)).toMatch(/· מול אשתקד ללא שינוי$/); // no budget: no budget part
  });
});

describe("B: same period last year", () => {
  it("compares only months closed now whose month a year earlier exists", () => {
    const r = samePeriodLastYear(ledger, "2026-01-01", "2026-12-31", today, (t) => sum(t[FOOD]));
    expect(r).toEqual({ months: ["2026-01", "2026-02"], now: 2300, before: 2100, change: 200, pct: 10 });
    expect(periodLine(r!)).toBe("מול אותה תקופה ב-2025: 🔺 200 ₪ (+10%) · ינואר–פברואר 2026");
    expect(samePeriodLastYear(ledger, "2025-01-01", "2025-12-31", today, (t) => sum(t[FOOD]))).toBeNull();
  });
});

describe("C: year vs year", () => {
  it("per block, totals, balance and moves over the same closed months", () => {
    const y = compareYears(ledger, 2026, today)!;
    expect(y.months).toEqual(["2026-01", "2026-02"]);
    // Spec v7c R6: the headline style; blocks one per line behind 📋.
    expect(yearReport(y)).toBe([
      "📊 השוואה שנתית · 2026 מול 2025",
      "(ינואר–פברואר בשתי השנים)",
      "הוצאות: 2,850 ₪ 🔴 +10% (🔺 250 ₪)",
      "הכנסות: 19,000 ₪ 🟢 +6% (🔺 1,000 ₪)",
      "חסכונות: 1,200 ₪ 🟠 +20% (🔺 200 ₪)",
      "מאזן: +14,950 ₪ 🟢 (ב-2025: +14,400 ₪)",
      "",
      "🔺 עלו הכי הרבה:",
      `• ${FOOD} 2,300 ₪ (🔺 200 ₪)`,
      `• ${FUN} 550 ₪ (🔺 50 ₪)`,
    ].join("\n"));
    expect(yearDetails(y)).toBe([
      "📋 2026 מול 2025 · לפי בלוקים (ינואר–פברואר)",
      `• ${FOOD} 2,300 ₪ מול 2,100 ₪ · 🔴 +10% (🔺 200 ₪)`,
      `• ${FUN} 550 ₪ מול 500 ₪ · 🔴 +10% (🔺 50 ₪)`,
      `💰 ${INCOME} 19,000 ₪ מול 18,000 ₪ · 🟢 +6% (🔺 1,000 ₪)`,
      `🟠 ${SAVINGS} 1,200 ₪ מול 1,000 ₪ · +20% (🔺 200 ₪)`,
      "",
      "השורות שזזו הכי הרבה: קניות בסופר 🔺 200 ₪, מסעדות 🔺 50 ₪",
    ].join("\n"));
    expect(compareYears(ledger, 2025, today)).toBeNull();
  });

  it("the command is read in code", () => {
    expect(yearCommand("השוואה שנתית")).toBeNull();
    expect(yearCommand("השוואה 2026")).toBe(2026);
    expect(yearCommand("השוואת שנים")).toBeNull();
    expect(yearCommand("השוואה בין סופר למסעדות")).toBeUndefined();
  });
});
