import type { Ledger } from "../chat/ledger.js";
import { budgetsFor } from "../db/budgets.js";
import type { Db } from "../db/client.js";
import { compareMonth } from "./compare.js";
import { approvalSummary } from "./text.js";

/**
 * The summary after ✓ (spec v7 B5c): only for a month whose run is done and whose sheet the reloaded ledger has, and
 * only once per month (an atomic insert into chat_state under a fixed non-chat id marks it sent).
 */
export async function summaryOnce(db: Db, ledger: Ledger, month: string): Promise<string | null> {
  const run = await db.execute({ sql: "SELECT stage FROM month_runs WHERE month = ?", args: [month] });
  if (run.rows[0]?.["stage"] !== "done" || !ledger.has(month)) return null;
  const marked = await db.execute({ sql: "INSERT OR IGNORE INTO chat_state (chat_id, key, value) VALUES ('summary', ?, '{}')", args: [`budget_summary:${month}`] });
  if (marked.rowsAffected === 0) return null;
  return approvalSummary(compareMonth(ledger, await budgetsFor(db, month), month));
}
