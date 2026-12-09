import { INCOME, type Ledger, type Terms } from "../chat/ledger.js";
import type { Db } from "../db/client.js";
import { MONTH_SQL } from "../month/index.js";

/** One charge of a label in a month: from the rows (with a name) or from the sheet's cell (amount only). */
export interface Charge { date: string | null; merchant: string | null; amount: number }

/** A label's charges in one month (spec v9 P2, P4). */
export interface LabelDetail {
  label: string;
  charges: Charge[];
  /** "rows" when the stored rows are used, "sheet" when only the sheet's cell amounts are known. */
  from: "rows" | "sheet";
  total: number;
  /** The sheet's total when the stored rows do not add up to it. */
  sheetTotal: number | null;
}

export interface MonthDetail { month: string; category: string; labels: LabelDetail[]; total: number; closed: boolean }

const round = (n: number) => Math.round(n * 100) / 100;
const sum = (xs: number[]) => round(xs.reduce((s, x) => s + x, 0));

/** The stored, not excluded rows of a block (one label or all) in a month, by the month rule the sheet uses. */
async function storedCharges(db: Db, month: string, category: string, label: string | null): Promise<Map<string, Charge[]>> {
  const r = await db.execute({
    sql: `SELECT date, merchant, subcategory, CASE WHEN category = ? THEN -amount ELSE amount END AS value FROM transactions
          WHERE excluded = 0 AND category = ? ${label ? "AND subcategory = ?" : ""} AND (${MONTH_SQL}) = ? ORDER BY date, id`,
    args: label ? [INCOME, category, label, month] : [INCOME, category, month],
  });
  const out = new Map<string, Charge[]>();
  for (const row of r.rows) {
    const key = String(row["subcategory"] ?? "ללא שם");
    (out.get(key) ?? out.set(key, []).get(key)!).push({ date: String(row["date"]), merchant: String(row["merchant"]), amount: round(Number(row["value"])) });
  }
  return out;
}

/**
 * A block or one label in a month. A closed month (in the ledger) trusts the sheet: its rows are listed when they add
 * up to the sheet, listed with the sheet's total when they do not, and the sheet's cell amounts stand in when none are
 * stored. A month not closed yet lists the stored rows only.
 */
export async function monthDetail(db: Db, ledger: Ledger, terms: Map<string, Terms>, month: string, category: string, label: string | null): Promise<MonthDetail> {
  const stored = await storedCharges(db, month, category, label);
  const sheet = ledger.get(month)?.[category];
  const closed = ledger.has(month);
  const names = label ? [label] : [...new Set([...Object.keys(sheet ?? {}), ...stored.keys()])];
  const labels: LabelDetail[] = [];
  for (const name of names) {
    const rows = stored.get(name) ?? [];
    const sheetTotal = closed ? round(sheet?.[name] ?? 0) : null;
    if (closed && !rows.length) {
      const amounts = terms.get(month)?.[category]?.[name] ?? (sheetTotal ? [sheetTotal] : []);
      if (amounts.length) labels.push({ label: name, charges: amounts.map((amount) => ({ date: null, merchant: null, amount })), from: "sheet", total: sheetTotal ?? sum(amounts), sheetTotal: null });
      continue;
    }
    if (!rows.length) continue;
    const total = sum(rows.map((c) => c.amount));
    const off = sheetTotal !== null && Math.abs(total - sheetTotal) >= 1;
    labels.push({ label: name, charges: rows, from: "rows", total: off ? sheetTotal! : total, sheetTotal: off ? sheetTotal : null });
  }
  labels.sort((a, b) => b.total - a.total);
  return { month, category, labels, total: sum(labels.map((l) => l.total)), closed };
}
