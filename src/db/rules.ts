import { parseRules, type Rule } from "../categorize/rules.js";
import type { Db } from "./client.js";

export interface StoredRule extends Rule {
  id: number;
  createdBy: string;
}

export async function loadRules(db: Db): Promise<StoredRule[]> {
  const r = await db.execute("SELECT id, pattern, amount, txn_hash, category, subcategory, note, created_by FROM rules WHERE active = 1 ORDER BY id");
  return r.rows.map((row) => ({
    id: Number(row["id"]),
    pattern: String(row["pattern"]),
    amount: row["amount"] === null ? null : Number(row["amount"]),
    txnHash: row["txn_hash"] === null ? null : String(row["txn_hash"]),
    category: String(row["category"]),
    subcategory: String(row["subcategory"]),
    note: String(row["note"]),
    createdBy: String(row["created_by"]),
  }));
}

export async function addRule(db: Db, rule: Rule, createdBy: string): Promise<number> {
  const r = await db.execute({
    sql: "INSERT INTO rules (pattern, amount, txn_hash, category, subcategory, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
    args: [rule.pattern, rule.amount, rule.txnHash, rule.category, rule.subcategory, rule.note, createdBy],
  });
  return Number(r.lastInsertRowid);
}

/** Undo keeps the row (never deleted), so who changed what stays visible. */
export async function deactivateRule(db: Db, id: number): Promise<void> {
  await db.execute({ sql: "UPDATE rules SET active = 0 WHERE id = ?", args: [id] });
}

export async function activateRule(db: Db, id: number): Promise<void> {
  await db.execute({ sql: "UPDATE rules SET active = 1 WHERE id = ?", args: [id] });
}

export async function getRule(db: Db, id: number): Promise<(StoredRule & { active: boolean }) | null> {
  const r = await db.execute({ sql: "SELECT id, pattern, amount, txn_hash, category, subcategory, note, created_by, active FROM rules WHERE id = ?", args: [id] });
  const row = r.rows[0];
  return row ? {
    id: Number(row["id"]), pattern: String(row["pattern"]), amount: row["amount"] === null ? null : Number(row["amount"]),
    txnHash: row["txn_hash"] === null ? null : String(row["txn_hash"]), category: String(row["category"]), subcategory: String(row["subcategory"]),
    note: String(row["note"]), createdBy: String(row["created_by"]), active: Number(row["active"]) === 1,
  } : null;
}

/** One-time seed from the private merchant-map CSV; refuses when the table already holds rules. */
export async function seedRules(db: Db, csvText: string): Promise<number> {
  const n = await db.execute("SELECT COUNT(*) AS n FROM rules");
  if (Number(n.rows[0]?.["n"] ?? 0) > 0) throw new Error("rules table is not empty; the seed runs once");
  const rules = parseRules(csvText);
  for (const rule of rules) await addRule(db, rule, "seed");
  return rules.length;
}
