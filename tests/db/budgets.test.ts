import { describe, expect, it } from "vitest";
import { openDb } from "../../src/db/client.js";
import { budgetsFor, setBudget } from "../../src/db/budgets.js";

// Synthetic blocks and amounts only.
const FOOD = "בלוק מזון";
const by = "owner";

describe("budgets", () => {
  it("a change in month M leaves earlier months unchanged", async () => {
    const db = await openDb(":memory:");
    await setBudget(db, { category: FOOD, subcategory: null, amount: 1500, fromMonth: "2026-09", createdBy: by });
    await setBudget(db, { category: FOOD, subcategory: null, amount: 1800, fromMonth: "2026-11", createdBy: by });
    expect(await budgetsFor(db, "2026-08")).toEqual([]);
    expect((await budgetsFor(db, "2026-10"))[0]!.amount).toBe(1500);
    expect((await budgetsFor(db, "2026-11"))[0]!.amount).toBe(1800);
    expect((await budgetsFor(db, "2027-01"))[0]!.amount).toBe(1800);
  });

  it("keeps a block and a label in it apart, and the later of two rows for the same month wins", async () => {
    const db = await openDb(":memory:");
    await setBudget(db, { category: FOOD, subcategory: null, amount: 1500, fromMonth: "2026-11", createdBy: by });
    await setBudget(db, { category: FOOD, subcategory: "ירקן", amount: 200, fromMonth: "2026-11", createdBy: by });
    await setBudget(db, { category: FOOD, subcategory: "ירקן", amount: 250, fromMonth: "2026-11", createdBy: by });
    expect(await budgetsFor(db, "2026-11")).toEqual([
      { category: FOOD, subcategory: null, amount: 1500, fromMonth: "2026-11" },
      { category: FOOD, subcategory: "ירקן", amount: 250, fromMonth: "2026-11" },
    ]);
  });

  it("amount 0 removes a budget from that month on", async () => {
    const db = await openDb(":memory:");
    await setBudget(db, { category: FOOD, subcategory: null, amount: 1500, fromMonth: "2026-09", createdBy: by });
    await setBudget(db, { category: FOOD, subcategory: null, amount: 0, fromMonth: "2026-11", createdBy: by });
    expect(await budgetsFor(db, "2026-10")).toHaveLength(1);
    expect(await budgetsFor(db, "2026-11")).toEqual([]);
  });

  it("refuses a bad month or a negative amount", async () => {
    const db = await openDb(":memory:");
    await expect(setBudget(db, { category: FOOD, subcategory: null, amount: 10, fromMonth: "2026-13", createdBy: by })).rejects.toThrow(/YYYY-MM/);
    await expect(setBudget(db, { category: FOOD, subcategory: null, amount: -1, fromMonth: "2026-11", createdBy: by })).rejects.toThrow(/zero or more/);
  });
});
