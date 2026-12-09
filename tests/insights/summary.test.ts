import { describe, expect, it } from "vitest";
import { INCOME, type Ledger } from "../../src/chat/ledger.js";
import { openDb } from "../../src/db/client.js";
import { setBudget } from "../../src/db/budgets.js";
import { summaryOnce } from "../../src/insights/summary.js";
import { monthActions, type MonthActionDeps } from "../../src/month/actions.js";
import { MemoryStore } from "../../src/store/index.js";
import { FakeTelegram } from "../../src/telegram/api.js";

// Synthetic book: invented amounts only.
const FOOD = "סופר, מזון ופארם";
const ledger: Ledger = new Map([
  ["2026-09", { [FOOD]: { "קניות בסופר": 900 }, [INCOME]: { "משכורת": 9000 } }],
  ["2026-10", { [FOOD]: { "קניות בסופר": 1250 }, [INCOME]: { "משכורת": 9300 } }],
]);

describe("summary after ✓", () => {
  it("is sent once per approved month, and never for a month not done", async () => {
    const db = await openDb(":memory:");
    await setBudget(db, { category: FOOD, subcategory: null, amount: 1000, fromMonth: "2026-09", createdBy: "owner" });
    await db.execute("INSERT INTO month_runs (month, stage) VALUES ('2026-10', 'review')");
    expect(await summaryOnce(db, ledger, "2026-10")).toBeNull();
    await db.execute("UPDATE month_runs SET stage = 'done' WHERE month = '2026-10'");
    const first = await summaryOnce(db, ledger, "2026-10");
    expect(first).toMatch(/^📊 סיכום · אוקטובר 2026/);
    expect(first).toContain(`• ${FOOD} 1,250 ₪ / 1,000 ₪ 🔴 חריגה 250 ₪`);
    expect(first).toContain("כדי לראות כמה נשאר לחלוקה"); // the month has budgets, no expected income (spec v7d D2)
    expect(first).toMatch(/לפירוט לפי בלוקים: "תקציב אוקטובר"$/);
    expect(await summaryOnce(db, ledger, "2026-10")).toBeNull(); // a second approval sends nothing
  });

  it("a refused ✓ (no review copy) gets no summary", async () => {
    const store = new MemoryStore();
    const db = await openDb(":memory:");
    const deps: MonthActionDeps = { db, core: {} as never, tg: new FakeTelegram(), taxonomy: {}, exports: store, books: store,
      workbook: "book 2026.xlsx", backups: store, today: () => "2026-11-02", log: () => {}, ledger };
    expect(await monthActions(deps).approve("2026-10")).toMatch(/אין עותק לבדיקה/);
  });
});
