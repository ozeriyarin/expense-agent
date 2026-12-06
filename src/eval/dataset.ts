import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Example } from "../categorize/prompt.js";
import type { Db } from "../db/client.js";
import { normLabel } from "../export/month-sheet.js";
import type { TruthRow } from "./truth.js";

/** Rolling set (decision 2026-12-03): the latest 12 approved months; older months are archived, never deleted. */
export const ROLLING_MONTHS = 12;
const MONTH_FILE = /^\d{4}-\d{2}\.jsonl$/;

/**
 * Replaces one month of the eval set in the DB (spec v6-deploy D2) and archives every month older than the latest 12.
 * Returns the months that moved to the archive by this call.
 */
export async function saveEvalMonth(db: Db, month: string, rows: readonly TruthRow[], archived = false): Promise<{ archived: string[] }> {
  await db.batch([
    { sql: "DELETE FROM eval_rows WHERE month = ?", args: [month] },
    ...rows.map((r) => ({ sql: "INSERT INTO eval_rows (month, archived, row) VALUES (?, ?, ?)", args: [month, archived ? 1 : 0, JSON.stringify(r)] })),
  ], "write");
  const live = (await db.execute("SELECT DISTINCT month FROM eval_rows WHERE archived = 0 ORDER BY month")).rows.map((r) => String(r["month"]));
  const old = live.slice(0, Math.max(0, live.length - ROLLING_MONTHS));
  for (const m of old) await db.execute({ sql: "UPDATE eval_rows SET archived = 1 WHERE month = ?", args: [m] });
  return { archived: old };
}

/** The live eval set: the latest 12 approved months, in month order. */
export async function loadEvalSet(db: Db): Promise<TruthRow[]> {
  const r = await db.execute("SELECT row FROM eval_rows WHERE archived = 0 ORDER BY month, id");
  return r.rows.map((x) => JSON.parse(String(x["row"])) as TruthRow);
}

/** The eval set as files (`<month>.jsonl`, archived ones under `archive/`): read once by `npm run migrate:data`. */
export function readEvalFiles(dir: string): Array<{ month: string; archived: boolean; rows: TruthRow[] }> {
  const read = (folder: string, archived: boolean) =>
    !existsSync(folder) ? [] : readdirSync(folder).filter((f) => MONTH_FILE.test(f)).sort().map((f) => ({
      month: f.slice(0, 7),
      archived,
      rows: readFileSync(join(folder, f), "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as TruthRow),
    }));
  return [...read(join(dir, "archive"), true), ...read(dir, false)];
}

/** Every month file into the DB, archived months first so the rolling rule sees them in order. */
export async function migrateEvalFiles(db: Db, dir: string): Promise<Array<{ month: string; archived: boolean; rows: number }>> {
  const out: Array<{ month: string; archived: boolean; rows: number }> = [];
  for (const f of readEvalFiles(dir)) {
    await saveEvalMonth(db, f.month, f.rows, f.archived);
    out.push({ month: f.month, archived: f.archived, rows: f.rows.length });
  }
  const live = new Set((await db.execute("SELECT DISTINCT month FROM eval_rows WHERE archived = 0")).rows.map((r) => String(r["month"])));
  return out.map((m) => ({ ...m, archived: !live.has(m.month) }));
}

/** FNV-1a: a stable bucket per merchant, so the split never changes between runs. */
function bucket(merchant: string): number {
  let h = 0x811c9dc5;
  for (const ch of normLabel(merchant)) h = Math.imul(h ^ ch.codePointAt(0)!, 0x01000193) >>> 0;
  return h % 100;
}

/**
 * Split by merchant (spec): a merchant is either an example or a test row, never both, so the score measures
 * merchants the model has not been shown.
 */
export function splitByMerchant(rows: readonly TruthRow[], testPercent = 50): { train: TruthRow[]; test: TruthRow[] } {
  const train: TruthRow[] = [];
  const test: TruthRow[] = [];
  for (const r of rows) (bucket(r.merchant) < testPercent ? test : train).push(r);
  return { train, test };
}

/** One example per merchant; per merchant and amount when the owner filed the same merchant under different labels. */
export function examplesFrom(rows: readonly TruthRow[]): Example[] {
  const byMerchant = new Map<string, TruthRow[]>();
  for (const r of rows) byMerchant.set(normLabel(r.merchant), [...(byMerchant.get(normLabel(r.merchant)) ?? []), r]);
  const out: Example[] = [];
  for (const group of byMerchant.values()) {
    const labels = new Set(group.map((r) => `${r.category}|${r.subcategory}`));
    const first = group[0]!;
    if (labels.size === 1) out.push({ merchant: first.merchant, amount: null, category: first.category, subcategory: first.subcategory });
    else {
      const seen = new Set<string>();
      for (const r of group) {
        const key = `${r.amount}|${r.category}|${r.subcategory}`;
        if (!seen.has(key)) { seen.add(key); out.push({ merchant: r.merchant, amount: r.amount, category: r.category, subcategory: r.subcategory }); }
      }
    }
  }
  return out;
}
