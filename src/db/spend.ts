import type { CallLogEntry } from "../core/hooks.js";
import type { Db } from "./client.js";

/** One row per model call (spec v6-deploy D9): what the monthly budget is counted from. Never content, only usage. */
export function callLogger(db: Db): (entry: CallLogEntry) => Promise<void> {
  return async (e) => {
    await db.execute({
      sql: `INSERT INTO call_log (step, provider, model, input_tokens, output_tokens, cache_read_tokens, cost_usd, latency_ms)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [e.step, e.provider, e.model, e.usage.inputTokens, e.usage.outputTokens, e.usage.cacheReadTokens, e.costUsd, Math.round(e.latencyMs)],
    });
  };
}

/** Total model spend in a calendar month (`YYYY-MM`, by the UTC time the call was logged). */
export async function monthSpend(db: Db, month: string): Promise<number> {
  const r = await db.execute({ sql: "SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM call_log WHERE substr(at, 1, 7) = ?", args: [month] });
  return Number(r.rows[0]?.["usd"] ?? 0);
}

/** For `createCore({ syncSpend })`: this month's spend, read again before every call, so restarts and other processes count. */
export function monthSpendSync(db: Db, now: () => Date = () => new Date()): () => Promise<number> {
  return () => monthSpend(db, now().toISOString().slice(0, 7));
}
