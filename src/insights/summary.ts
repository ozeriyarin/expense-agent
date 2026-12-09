import type { Ledger } from "../chat/ledger.js";
import { budgetsFor } from "../db/budgets.js";
import type { Db } from "../db/client.js";
import { compareMonth } from "./compare.js";
import { planOf } from "./plan.js";
import { approvalSummary } from "./text.js";

/** The summary after ✓ (spec v7 B5c) for a done month, once: built first, then marked sent by an atomic insert. */
export async function summaryOnce(db: Db, ledger: Ledger, month: string): Promise<string | null> {
  const run = await db.execute({ sql: "SELECT stage FROM month_runs WHERE month = ?", args: [month] });
  if (run.rows[0]?.["stage"] !== "done" || !ledger.has(month)) return null;
  const budgets = await budgetsFor(db, month);
  const text = approvalSummary(compareMonth(ledger, budgets, month), budgets.length ? planOf(budgets) : undefined);
  const marked = await db.execute({ sql: "INSERT OR IGNORE INTO chat_state (chat_id, key, value) VALUES ('summary', ?, '{}')", args: [`budget_summary:${month}`] });
  return marked.rowsAffected === 0 ? null : text;
}
