import type { Db } from "./client.js";

export interface OpenQuestion {
  id: number;
  txnId: number;
  type: string;
  text: string;
  options: string[];
}

export async function listOpenQuestions(db: Db): Promise<OpenQuestion[]> {
  const r = await db.execute("SELECT id, txn_id, type, text, options FROM questions WHERE answer IS NULL ORDER BY id");
  return r.rows.map((row) => ({
    id: Number(row["id"]),
    txnId: Number(row["txn_id"]),
    type: String(row["type"]),
    text: String(row["text"]),
    options: JSON.parse(String(row["options"])) as string[],
  }));
}

export async function openQuestionCount(db: Db): Promise<number> {
  const r = await db.execute("SELECT COUNT(*) AS n FROM questions WHERE answer IS NULL");
  return Number(r.rows[0]?.["n"] ?? 0);
}

/** "אחר" on a category question, then a label from the menus: the row gets that label, the question is closed. */
export async function answerWithLabel(db: Db, id: number, category: string, subcategory: string, note: string): Promise<void> {
  const q = await db.execute({ sql: "SELECT txn_id FROM questions WHERE id = ? AND type = 'category' AND answer IS NULL", args: [id] });
  const row = q.rows[0];
  if (!row) throw new Error(`question ${id} not found or already answered`);
  await db.execute({
    sql: "UPDATE transactions SET category = ?, subcategory = ?, confidence = 1, categorized_by = 'owner' WHERE id = ?",
    args: [category, subcategory, Number(row["txn_id"])],
  });
  await db.execute({ sql: "UPDATE questions SET answer = ?, note = ?, answered_at = datetime('now') WHERE id = ?", args: [`${category} / ${subcategory}`, note, id] });
}

/**
 * A chat payment and the file's row for it are one transaction (decision 2026-11-10): the file row stays (exact date,
 * the bank's wording) and takes the chat row's label unless the owner already labelled it; the chat row stops counting.
 */
export async function mergeChatInto(db: Db, chatTxnId: number, fileTxnId: number): Promise<void> {
  const chat = await db.execute({ sql: "SELECT category, subcategory FROM transactions WHERE id = ? AND source = 'chat'", args: [chatTxnId] });
  const c = chat.rows[0];
  if (!c) throw new Error(`chat row ${chatTxnId} not found`);
  await db.execute({
    sql: "UPDATE transactions SET category = ?, subcategory = ?, confidence = 1, categorized_by = 'chat-merge' WHERE id = ? AND source <> 'chat' AND (categorized_by IS NULL OR categorized_by NOT LIKE 'owner%')",
    args: [c["category"] === null ? null : String(c["category"]), c["subcategory"] === null ? null : String(c["subcategory"]), fileTxnId],
  });
  await db.execute({ sql: "UPDATE transactions SET excluded = 1, excluded_reason = ? WHERE id = ?", args: [`merged_with:${fileTxnId}`, chatTxnId] });
}

/** Yarin's answer is applied to the transaction and kept forever; export never runs with open questions. */
export async function answerQuestion(db: Db, id: number, answer: string, note?: string): Promise<void> {
  const q = await db.execute({ sql: "SELECT txn_id, type, options FROM questions WHERE id = ? AND answer IS NULL", args: [id] });
  const row = q.rows[0];
  if (!row) throw new Error(`question ${id} not found or already answered`);
  const options = JSON.parse(String(row["options"])) as string[];
  if (!options.includes(answer)) throw new Error(`answer must be one of ${options.join(", ")}`);
  const txnId = Number(row["txn_id"]);

  if (row["type"] === "unmatched_settlement") {
    if (answer === "cash_withdrawal") {
      await db.execute({ sql: "UPDATE transactions SET kind = 'cash_withdrawal', excluded = 0, excluded_reason = NULL WHERE id = ?", args: [txnId] });
    } else if (answer === "other") {
      await db.execute({ sql: "UPDATE transactions SET kind = 'unknown', excluded = 0, excluded_reason = NULL WHERE id = ?", args: [txnId] });
    } // "settlement": stays excluded as a transfer
  } else if (row["type"] === "chat_match") {
    if (answer.startsWith("merge:")) await mergeChatInto(db, txnId, Number(answer.slice(6)));
    else if (answer === "remove") await db.execute({ sql: "UPDATE transactions SET excluded = 1, excluded_reason = 'removed_at_month_end' WHERE id = ? AND source = 'chat'", args: [txnId] });
    // "separate" (two real payments) and "keep" (paid from an account we do not import): the chat row counts as it is
  } else if (row["type"] === "category" && answer !== "other") {
    const [category, subcategory] = answer.split(" / ");
    await db.execute({
      sql: "UPDATE transactions SET category = ?, subcategory = ?, confidence = 1, categorized_by = 'owner' WHERE id = ?",
      args: [category ?? "", subcategory ?? "", txnId],
    });
  }
  await db.execute({
    sql: "UPDATE questions SET answer = ?, note = ?, answered_at = datetime('now') WHERE id = ?",
    args: [answer, note ?? null, id],
  });
}
