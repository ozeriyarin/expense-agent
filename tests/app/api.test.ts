import { describe, expect, it } from "vitest";
import { appApi, type MonthView, type TrendView, type YearView } from "../../src/app/api.js";
import { CATEGORIES } from "../../src/categorize/taxonomy.js";
import { INCOME, periodTotals, SAVINGS, type Ledger, type Terms } from "../../src/chat/ledger.js";
import { setBudget } from "../../src/db/budgets.js";
import { openDb } from "../../src/db/client.js";
import type { MonthDetail } from "../../src/insights/detail.js";

// Synthetic numbers only.
const FOOD = CATEGORIES.find((c) => c !== INCOME && c !== SAVINGS)!;
const TODAY = "2026-03-15";

async function setup() {
  const db = await openDb(":memory:");
  let n = 0;
  const row = async (date: string, merchant: string, amount: number, category: string, sub: string) => {
    n += 1;
    await db.execute({
      sql: `INSERT INTO transactions (txn_hash, source, account, date, merchant, amount, currency, kind, category, subcategory)
            VALUES (?, 'cal', 'x', ?, ?, ?, 'ILS', 'purchase', ?, ?)`,
      args: [`h${n}`, date, merchant, amount, category, sub],
    });
  };
  await row("2026-03-02", "Shop A", 100, FOOD, "סופר");
  await row("2026-03-05", "Shop B", 50.5, FOOD, "סופר");
  await row("2026-03-06", "Cafe", 30, FOOD, "קפה");
  await row("2026-03-01", "Employer", -5000, INCOME, "משכורת");
  await row("2026-01-10", "Shop A", 999, FOOD, "סופר"); // January comes from the sheet, not from this row
  const ledger: Ledger = new Map([
    ["2026-01", { [FOOD]: { "סופר": 400, "קפה": 20 }, [INCOME]: { "משכורת": 5000 }, [SAVINGS]: { "קרן": 500 } }],
    ["2026-02", { [FOOD]: { "סופר": 300 } }],
    ["2025-01", { [FOOD]: { "סופר": 350 } }],
    ["2025-03", { [FOOD]: { "סופר": 280, "מאפיה": 15 } }],
  ]);
  const terms = new Map<string, Terms>([["2026-01", { [FOOD]: { "סופר": [150, 250], "קפה": [20] } }]]);
  let refreshed = 0;
  const api = appApi({ db, ledger, terms, today: () => TODAY, refreshLedger: async () => { refreshed += 1; } });
  return { db, ledger, api, refreshed: () => refreshed };
}

describe("dashboard API (spec v14 D1, D4)", () => {
  it("year: one entry per month with its source, the sheet's balance, and the same totals periodTotals gives the chat", async () => {
    const { db, ledger, api, refreshed } = await setup();
    const r = await api("year", "year=2026");
    expect(r.status).toBe(200);
    const y = r.json as YearView;
    expect(y.months.map((m) => m.source)).toEqual(["sheet", "sheet", "db", ...Array(9).fill("missing")]);
    expect(y.months[0]).toEqual({ month: "2026-01", source: "sheet", income: 5000, savings: 500, expenses: 420, balance: 4080 });
    expect(y.months[2]).toMatchObject({ month: "2026-03", income: 5000, expenses: 180.5 });
    expect(y.months[5]).toMatchObject({ income: null, balance: null });
    const chat = await periodTotals(db, ledger, "2026-01-01", "2026-12-31", TODAY);
    for (const m of y.months.filter((x) => x.expenses !== null)) {
      const t = chat.perMonth.get(m.month)!;
      const expenses = Object.entries(t).filter(([c]) => c !== INCOME && c !== SAVINGS).flatMap(([, l]) => Object.values(l)).reduce((s, v) => s + v, 0);
      expect(m.expenses).toBeCloseTo(expenses, 2);
    }
    expect(y.blocks.find((b) => b.category === FOOD)!.labels).toEqual(expect.arrayContaining(["סופר", "קפה", "מאפיה"]));
    expect(refreshed()).toBe(1);
  });

  it("month: blocks with labels largest first; the budget lines only where a budget exists", async () => {
    const { db, api } = await setup();
    let m = (await api("month", "month=2026-03")).json as MonthView;
    expect(m.source).toBe("db");
    expect(m.blocks.find((b) => b.category === FOOD)).toEqual({ category: FOOD, total: 180.5, labels: [{ label: "סופר", total: 150.5 }, { label: "קפה", total: 30 }] });
    expect(m.budget).toEqual({ has: false, blocks: [], labels: [] });
    await setBudget(db, { category: FOOD, subcategory: null, amount: 150, fromMonth: "2026-02", createdBy: "t" });
    await setBudget(db, { category: FOOD, subcategory: "קפה", amount: 40, fromMonth: "2026-02", createdBy: "t" });
    m = (await api("month", "month=2026-03")).json as MonthView;
    expect(m.budget.has).toBe(true);
    expect(m.budget.blocks).toEqual([expect.objectContaining({ category: FOOD, subcategory: null, actual: 180.5, budget: 150, diff: 30.5 })]);
    expect(m.budget.labels).toEqual([expect.objectContaining({ category: FOOD, subcategory: "קפה", actual: 30, budget: 40 })]);
    const jan = (await api("month", "month=2026-01")).json as MonthView;
    expect(jan.budget.has).toBe(false);
    expect((await api("month", "month=2026-07")).json).toMatchObject({ source: "missing", blocks: [] });
  });

  it("detail: a closed month's sheet amounts, an open month's rows", async () => {
    const { api } = await setup();
    const jan = (await api("detail", `month=2026-01&category=${encodeURIComponent(FOOD)}`)).json as MonthDetail;
    expect(jan.closed).toBe(true);
    expect(jan.labels.find((l) => l.label === "סופר")).toMatchObject({ total: 400, sheetTotal: 400 });
    const mar = (await api("detail", `month=2026-03&category=${encodeURIComponent(FOOD)}&label=${encodeURIComponent("סופר")}`)).json as MonthDetail;
    expect(mar.labels).toEqual([expect.objectContaining({ label: "סופר", from: "rows", total: 150.5 })]);
    expect(mar.labels[0]!.charges.map((c) => c.merchant)).toEqual(["Shop A", "Shop B"]);
  });

  it("detail: an open month's rows with no label are found under \"ללא שם\", as the month view lists them", async () => {
    const { db, api } = await setup();
    await db.execute({
      sql: `INSERT INTO transactions (txn_hash, source, account, date, merchant, amount, currency, kind, category, subcategory)
            VALUES ('hx', 'cal', 'x', '2026-03-09', 'Kiosk', 12, 'ILS', 'purchase', ?, NULL)`,
      args: [FOOD],
    });
    const m = (await api("month", "month=2026-03")).json as MonthView;
    expect(m.blocks.find((b) => b.category === FOOD)!.labels).toContainEqual({ label: "ללא שם", total: 12 });
    const d = (await api("detail", `month=2026-03&category=${encodeURIComponent(FOOD)}&label=${encodeURIComponent("ללא שם")}`)).json as MonthDetail;
    expect(d.labels.map((l) => [l.label, l.charges.map((c) => c.merchant)])).toEqual([["ללא שם", ["Kiosk"]]]);
    expect(d.total).toBe(12);
  });

  it("trend: this year's months and the same month last year, null where a month is missing", async () => {
    const { api } = await setup();
    const block = (await api("trend", `year=2026&category=${encodeURIComponent(FOOD)}`)).json as TrendView;
    expect(block.points.slice(0, 4)).toEqual([
      { month: "2026-01", value: 420, lastYear: 350 },
      { month: "2026-02", value: 300, lastYear: null },
      { month: "2026-03", value: 180.5, lastYear: 295 },
      { month: "2026-04", value: null, lastYear: null },
    ]);
    const label = (await api("trend", `year=2026&category=${encodeURIComponent(FOOD)}&label=${encodeURIComponent("קפה")}`)).json as TrendView;
    expect(label.points.slice(0, 3).map((p) => [p.value, p.lastYear])).toEqual([[20, 0], [0, null], [30, 0]]);
  });

  it("refuses a bad month, year, category or a missing category with 400, an unknown path with 404", async () => {
    const { api } = await setup();
    expect((await api("month", "month=2026-13")).status).toBe(400);
    expect((await api("month", "")).status).toBe(400);
    expect((await api("year", "year=19")).status).toBe(400);
    expect((await api("trend", "year=2026")).status).toBe(400);
    expect((await api("detail", "month=2026-01&category=nope")).status).toBe(400);
    expect((await api("detail", "month=2026-01")).status).toBe(400);
    expect((await api("other", "")).status).toBe(404);
  });
});
