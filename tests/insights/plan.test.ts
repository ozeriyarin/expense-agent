import { describe, expect, it } from "vitest";
import type { Budget } from "../../src/db/budgets.js";
import { leftLine, planOf, planSum } from "../../src/insights/plan.js";

// Invented budgets only.
const b = (category: string, amount: number, subcategory: string | null = null): Budget => ({ category, subcategory, amount, fromMonth: "2026-11" });

describe("left to plan (spec v7d D2)", () => {
  it("income − savings − expenses; a label inside a budgeted block is not counted twice", () => {
    const p = planOf([
      b("הכנסות", 20000),
      b("השקעות וחסכונות", 1500),
      b("דיור", 6000),
      b("לבוש וטיפוח", 1200),
      b("לבוש וטיפוח", 700, "ביגוד והנעלה"), // inside a budgeted block: already in its 1,200
      b("פנאי ובילויים", 400, "מסעדות"), // a block with label budgets only: they count
      b("פנאי ובילויים", 300, "סרטים"),
    ]);
    expect(p).toEqual({ income: 20000, savings: 1500, expenses: 7900, left: 10600 });
    expect(leftLine(p)).toBe("💰 נשאר לחלוקה: 10,600 ₪");
    expect(planSum(p)).toBe("הכנסה צפויה 20,000 ₪ − חיסכון 1,500 ₪ − הוצאות 7,900 ₪");
  });

  it("negative when the budgets pass the expected income", () => {
    const p = planOf([b("הכנסות", 5000), b("דיור", 6000.4), b("השקעות וחסכונות", 200)]);
    expect(p.left).toBeCloseTo(-1200.4);
    expect(leftLine(p)).toBe("🔴 חסר לחלוקה: 1,200 ₪");
  });

  it("without an expected income: says how to set it; income labels never count", () => {
    const p = planOf([b("הכנסות", 3000, "משכורת"), b("דיור", 6000)]);
    expect(p).toEqual({ income: null, savings: 0, expenses: 6000, left: null });
    expect(leftLine(p)).toBe("כדי לראות כמה נשאר לחלוקה, קבע הכנסה צפויה, למשל \"הכנסה צפויה 26000\".");
    expect(planSum(p)).toBe("הכנסה צפויה לא נקבעה − חיסכון 0 ₪ − הוצאות 6,000 ₪");
  });

  it("no budgets at all", () => {
    expect(planOf([])).toEqual({ income: null, savings: 0, expenses: 0, left: null });
  });
});
