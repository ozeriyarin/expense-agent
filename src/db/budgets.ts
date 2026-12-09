import type { Db } from "./client.js";

/** A monthly budget for a block (subcategory null) or one label in it; for the savings block it is a target. */
export interface Budget { category: string; subcategory: string | null; amount: number; fromMonth: string }

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Records a budget from `fromMonth` on; earlier months keep the budget they had. Amount 0 removes it. */
export async function setBudget(db: Db, b: Budget & { createdBy: string }): Promise<void> {
  if (!MONTH.test(b.fromMonth)) throw new Error(`budget: month must be YYYY-MM, got "${b.fromMonth}"`);
  if (!Number.isFinite(b.amount) || b.amount < 0) throw new Error("budget: amount must be zero or more");
  await db.execute({
    sql: "INSERT INTO budgets (category, subcategory, amount, from_month, created_by) VALUES (?, ?, ?, ?, ?)",
    args: [b.category, b.subcategory?.trim() ?? "", b.amount, b.fromMonth, b.createdBy],
  });
}

/** True once any budget was ever saved; before that "תקציב" proposes starting budgets. */
export async function hasBudgets(db: Db): Promise<boolean> {
  const r = await db.execute("SELECT 1 FROM budgets LIMIT 1");
  return r.rows.length > 0;
}

/** True once this block (subcategory null) or label ever had a budget row, removals included (spec v7d D5). */
export async function hasBudgetFor(db: Db, category: string, subcategory: string | null): Promise<boolean> {
  const r = await db.execute({
    sql: "SELECT 1 FROM budgets WHERE category = ? AND subcategory = ? LIMIT 1",
    args: [category, subcategory?.trim() ?? ""],
  });
  return r.rows.length > 0;
}

/** The budgets in force in `month`: per block or label, the latest row from that month or before; zero means none. */
export async function budgetsFor(db: Db, month: string): Promise<Budget[]> {
  const r = await db.execute({
    sql: `SELECT category, subcategory, amount, from_month FROM budgets b
          WHERE b.id = (SELECT id FROM budgets x WHERE x.category = b.category AND x.subcategory = b.subcategory
                        AND x.from_month <= ? ORDER BY x.from_month DESC, x.id DESC LIMIT 1)
            AND b.amount > 0
          ORDER BY category, subcategory`,
    args: [month],
  });
  return r.rows.map((x) => ({
    category: String(x["category"]),
    subcategory: String(x["subcategory"]) || null,
    amount: Number(x["amount"]),
    fromMonth: String(x["from_month"]),
  }));
}
