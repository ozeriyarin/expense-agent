import type { CatRow, Categorized, CategoryQuestion } from "../categorize/index.js";
import type { Db } from "./client.js";

/** Rows still without a category: this is what makes a failed run resumable. */
export async function loadUncategorized(db: Db): Promise<CatRow[]> {
  const r = await db.execute(
    `SELECT t.id, t.txn_hash, t.date, t.merchant, t.amount, t.kind, t.source FROM transactions t
     WHERE t.category IS NULL AND t.excluded = 0
       AND NOT EXISTS (SELECT 1 FROM questions q WHERE q.txn_id = t.id AND q.type = 'category' AND q.answer IS NULL)
     ORDER BY t.date, t.id`,
  );
  return r.rows.map((row) => ({
    id: Number(row["id"]),
    txnHash: String(row["txn_hash"]),
    date: String(row["date"]),
    merchant: String(row["merchant"]),
    amount: Number(row["amount"]),
    kind: String(row["kind"]),
    source: String(row["source"]),
  }));
}

/** Never overwrites a category already set (no row is categorized twice). */
export async function saveCategorized(db: Db, rows: readonly Categorized[]): Promise<void> {
  await db.batch(
    rows.map((c) => ({
      sql: "UPDATE transactions SET category = ?, subcategory = ?, confidence = ?, categorized_by = ? WHERE id = ? AND category IS NULL",
      args: [c.category, c.subcategory, c.confidence, c.by, c.id],
    })),
    "write",
  );
}

export const OTHER = "other";
export const labelOption = (category: string, subcategory: string) => `${category} / ${subcategory}`;

export async function saveCategoryQuestions(db: Db, questions: readonly CategoryQuestion[]): Promise<void> {
  if (questions.length === 0) return;
  await db.batch(
    questions.map((q) => ({
      sql: "INSERT INTO questions (txn_id, type, text, options) VALUES (?, 'category', ?, ?) ON CONFLICT (txn_id, type) DO NOTHING",
      args: [
        q.id,
        q.guess ? `Unsure (${q.guess.confidence.toFixed(2)})${q.guess.isNewLabel ? ", proposes a new label" : ""}` : "No model answer",
        JSON.stringify(q.guess ? [labelOption(q.guess.category, q.guess.subcategory), OTHER] : [OTHER]),
      ],
    })),
    "write",
  );
}
