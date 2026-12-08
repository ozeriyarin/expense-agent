import { describe, expect, it } from "vitest";
import { INCOME, SAVINGS, type Ledger } from "../../src/chat/ledger.js";
import { closedMonths, compareMonth, labelLine, lastClosedMonth } from "../../src/insights/compare.js";

// Synthetic book: invented amounts only.
const FOOD = "סופר, מזון ופארם";
const FUN = "פנאי ובילויים";
const ledger: Ledger = new Map([
  ["2026-07", { [FOOD]: { "קניות בסופר": 900 }, [FUN]: { "מסעדות": 100 }, [INCOME]: { "משכורת": 9000 }, [SAVINGS]: { "חסכון": 500 } }],
  ["2026-08", { [FOOD]: { "קניות בסופר": 1200 }, [FUN]: { "מסעדות": 300 }, [INCOME]: { "משכורת": 9000 }, [SAVINGS]: { "חסכון": 500 } }],
  ["2026-09", { [FOOD]: { "קניות בסופר": 1500 }, [FUN]: { "מסעדות": 200 }, [INCOME]: { "משכורת": 9000, "בונוס": 600 }, [SAVINGS]: { "חסכון": 800 } }],
  ["2026-10", { [FOOD]: { "קניות בסופר": 1000, "ירקן": 250 }, [FUN]: { "מסעדות": 450 }, [INCOME]: { "משכורת": 9300 }, [SAVINGS]: { "חסכון": 300 } }],
  ["2026-12", { [FOOD]: { "קניות בסופר": 50 } }], // the current month: never closed
]);
const budgets = [
  { category: FOOD, subcategory: null, amount: 1000, fromMonth: "2026-09" },
  { category: FOOD, subcategory: "ירקן", amount: 200, fromMonth: "2026-09" },
  { category: SAVINGS, subcategory: null, amount: 600, fromMonth: "2026-09" },
  { category: INCOME, subcategory: null, amount: 5000, fromMonth: "2026-09" }, // ignored: income has no budget
];

describe("compareMonth", () => {
  const r = compareMonth(ledger, budgets, "2026-10");
  const block = (c: string) => r.blocks.find((b) => b.category === c)!;

  it("closed months stop before the current month", () => {
    expect(closedMonths(ledger, "2026-12-08")).toEqual(["2026-07", "2026-08", "2026-09", "2026-10"]);
    expect(lastClosedMonth(ledger, "2026-12-08")).toBe("2026-10");
  });

  it("an expense block vs its budget, last month and the 3-month average", () => {
    expect(r.lastMonth).toBe("2026-09");
    expect(r.averageOver).toEqual(["2026-07", "2026-08", "2026-09"]);
    expect(block(FOOD)).toEqual({ category: FOOD, subcategory: null, kind: "expense", actual: 1250, budget: 1000, diff: 250, pct: 125,
      last: 1500, vsLast: -250, average: 1200, vsAverage: 50, lastYear: null, vsLastYear: null });
    expect(block(FUN)).toMatchObject({ actual: 450, budget: null, diff: null, pct: null, last: 200, vsLast: 250, average: 200 });
  });

  it("savings compare to their target; income gets no budget, only the two comparisons", () => {
    expect(block(SAVINGS)).toMatchObject({ kind: "savings", actual: 300, budget: 600, diff: -300, pct: 50 });
    expect(block(INCOME)).toMatchObject({ kind: "income", actual: 9300, budget: null, diff: null, last: 9600, vsLast: -300, average: 9200, vsAverage: 100 });
  });

  it("a label budget compares that label only, and every income line is listed", () => {
    expect(r.labels.find((l) => l.subcategory === "ירקן")).toMatchObject({ actual: 250, budget: 200, diff: 50, last: 0, vsLast: 250 });
    expect(r.labels.filter((l) => l.kind === "income").map((l) => [l.subcategory, l.actual, l.vsLast])).toEqual([["בונוס", 0, -600], ["משכורת", 9300, 300]]);
  });

  it("names the biggest moves vs last month", () => {
    expect(r.moves).toEqual([
      { category: FOOD, subcategory: "קניות בסופר", change: -500 },
      { category: FOOD, subcategory: "ירקן", change: 250 }, // a tie keeps sheet order
      { category: FUN, subcategory: "מסעדות", change: 250 },
    ]);
    expect(r.incomeMoves).toEqual([{ category: INCOME, subcategory: "בונוס", change: -600 }, { category: INCOME, subcategory: "משכורת", change: 300 }]);
  });

  it("the first month has nothing to compare to", () => {
    const first = compareMonth(ledger, [], "2026-07");
    expect(first.lastMonth).toBeNull();
    expect(first.averageOver).toEqual([]);
    expect(first.blocks.find((b) => b.category === FOOD)).toMatchObject({ actual: 900, last: null, vsLast: null, average: null });
    expect(first.moves).toEqual([]);
  });
});

describe("labelLine (review fix 2026-12-08)", () => {
  it("a label with no budget still gets its trend line", () => {
    expect(labelLine(ledger, budgets, "2026-10", FUN, "מסעדות")).toMatchObject({ actual: 450, budget: null, last: 200, vsLast: 250 });
  });
});
