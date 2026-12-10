import type { Db } from "./client.js";
import { addRule } from "./rules.js";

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

/**
 * Kinds whose rows go somewhere different each time (a Bit transfer to a friend, a cheque): asked per row and never
 * turned into a merchant rule. Every other kind is asked once per merchant (decision 2026-12-03).
 */
const PER_ROW_KINDS = "('bit', 'transfer', 'check', 'cash_withdrawal', 'unknown')";
const INCOME = "הכנסות";

export interface Sibling { questionId: number; txnId: number; date: string; amount: number }

/**
 * The name a learned rule and a question group use (decision 2026-12-06): foreign charges read "TOWN ~OPERATOR"
 * ("ELEFSINA ~OLYMPIA ODOS SA"), so the part after "~" is the merchant and every town of it matches; other names stay whole.
 */
export function ruleNameOf(merchant: string): string {
  const at = merchant.indexOf("~");
  const after = at >= 0 ? merchant.slice(at + 1).trim() : "";
  // A short name ("AMORE") would match unrelated shops anywhere, so it keeps its town.
  return after.length >= MIN_NAME ? after : merchant;
}
const MIN_NAME = 6;
const nameSql = (t: string) => `CASE WHEN instr(${t}.merchant, '~') > 0 AND length(trim(substr(${t}.merchant, instr(${t}.merchant, '~') + 1))) >= ${MIN_NAME}
  THEN trim(substr(${t}.merchant, instr(${t}.merchant, '~') + 1)) ELSE ${t}.merchant END`;

/** The open category questions one answer covers: this one plus the same merchant's, in the same direction. */
export async function questionGroup(db: Db, id: number): Promise<Sibling[]> {
  const r = await db.execute({
    sql: `SELECT q2.id, t2.id AS txn_id, t2.date, t2.amount FROM questions q JOIN transactions t ON t.id = q.txn_id
          JOIN transactions t2 ON (t2.id = t.id OR (t.kind NOT IN ${PER_ROW_KINDS} AND t2.kind NOT IN ${PER_ROW_KINDS}
            AND ${nameSql("t2")} = ${nameSql("t")} AND (t2.amount > 0) = (t.amount > 0)))
          JOIN questions q2 ON q2.txn_id = t2.id AND q2.type = 'category' AND q2.answer IS NULL
          WHERE q.id = ? AND q.type = 'category' ORDER BY t2.date, q2.id`,
    args: [id],
  });
  return r.rows.map((x) => ({ questionId: Number(x["id"]), txnId: Number(x["txn_id"]), date: String(x["date"]), amount: Number(x["amount"]) }));
}

/**
 * The owner's label for a category question: every row of the group gets it, every question of the group closes, and
 * a merchant rule is saved so the merchant is not asked again (decision 2026-12-03: every correction becomes a rule).
 * Per-row kinds get no rule; neither does a direction the rule could not cover (a refund labelled as an expense).
 */
async function fileGroup(db: Db, id: number, category: string, subcategory: string, answer: string, note: string | null): Promise<void> {
  const group = await questionGroup(db, id);
  if (!group.length) throw new Error(`question ${id} not found or already answered`);
  for (const g of group) {
    await db.execute({ sql: "UPDATE transactions SET category = ?, subcategory = ?, confidence = 1, categorized_by = 'owner' WHERE id = ?", args: [category, subcategory, g.txnId] });
    await db.execute({ sql: "UPDATE questions SET answer = ?, note = ?, answered_at = datetime('now') WHERE id = ?", args: [answer, g.questionId === id ? note : `same merchant as question ${id}`, g.questionId] });
  }
  const t = await db.execute({ sql: `SELECT merchant, amount, kind NOT IN ${PER_ROW_KINDS} AS grouped FROM transactions WHERE id = ?`, args: [group.find((g) => g.questionId === id)!.txnId] });
  const row = t.rows[0]!;
  const coversDirection = (Number(row["amount"]) > 0) !== (category === INCOME);
  if (Number(row["grouped"]) === 1 && coversDirection) {
    await addRule(db, { pattern: ruleNameOf(String(row["merchant"])), amount: null, txnHash: null, category, subcategory, note: "answered question" }, note ?? "owner");
  }
}

export async function getQuestion(db: Db, id: number): Promise<OpenQuestion | null> {
  const r = await db.execute({ sql: "SELECT id, txn_id, type, text, options FROM questions WHERE id = ?", args: [id] });
  const row = r.rows[0];
  return row ? { id: Number(row["id"]), txnId: Number(row["txn_id"]), type: String(row["type"]), text: String(row["text"]), options: JSON.parse(String(row["options"])) as string[] } : null;
}

const ROW_MONTH = `CASE WHEN t.kind = 'installment' AND t.billing_date IS NOT NULL
  THEN strftime('%Y-%m', t.billing_date, 'start of month', '-1 month') ELSE substr(t.date, 1, 7) END`;

/** The columns an answer can change on a transaction (spec v11 S2). */
const SNAPSHOT = ["kind", "excluded", "excluded_reason", "category", "subcategory", "confidence", "categorized_by"] as const;
type Snapshot = Record<(typeof SNAPSHOT)[number] | "id", unknown>;

async function snapshotRows(db: Db, ids: readonly number[]): Promise<Snapshot[]> {
  const r = await db.execute({ sql: `SELECT id, ${SNAPSHOT.join(", ")} FROM transactions WHERE id IN (${ids.map(() => "?").join(", ")})`, args: [...ids] });
  return r.rows.map((x) => Object.fromEntries(["id", ...SNAPSHOT].map((c) => [c, x[c] ?? null])) as Snapshot);
}

/** Undo of a settlement or same-payment answer: the saved rows come back as they were and the question reopens. */
async function undoSaved(db: Db, id: number): Promise<"undone" | "not_answered" | "month_closed" | "no_undo"> {
  const q = await db.execute({
    sql: `SELECT q.answer, q.before, EXISTS (SELECT 1 FROM month_runs m WHERE m.month = ${ROW_MONTH} AND m.stage = 'done') AS closed
          FROM questions q JOIN transactions t ON t.id = q.txn_id WHERE q.id = ?`,
    args: [id],
  });
  const row = q.rows[0];
  if (!row || row["answer"] === null) return "not_answered";
  if (row["before"] === null) return "no_undo";
  if (Number(row["closed"]) === 1) return "month_closed";
  for (const s of JSON.parse(String(row["before"])) as Snapshot[]) {
    await db.execute({ sql: `UPDATE transactions SET ${SNAPSHOT.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`, args: [...SNAPSHOT.map((c) => s[c] as string | number | null), Number(s.id)] });
  }
  await db.execute({ sql: "UPDATE questions SET answer = NULL, note = NULL, answered_at = NULL, before = NULL WHERE id = ?", args: [id] });
  return "undone";
}

/** True when an answered question can be undone from the chat (category answers, and others saved with v11). */
export async function canUndo(db: Db, id: number): Promise<boolean> {
  const r = await db.execute({ sql: "SELECT type, before FROM questions WHERE id = ? AND answer IS NOT NULL", args: [id] });
  const row = r.rows[0];
  return !!row && (row["type"] === "category" || row["before"] !== null);
}

/**
 * Undo of a category answer (decision 2026-12-03): the question and the questions it closed for the same merchant
 * open again, their rows lose the owner's label, and the merchant rule the answer saved is switched off (kept, never
 * deleted). Refused once any of those rows belongs to a closed month, whose sheet already holds the label.
 * Settlement and same-payment answers go to `undoSaved` (spec v11 S2).
 */
export async function undoAnswer(db: Db, id: number): Promise<"undone" | "not_answered" | "month_closed" | "no_undo"> {
  const type = (await db.execute({ sql: "SELECT type FROM questions WHERE id = ?", args: [id] })).rows[0]?.["type"];
  if (type !== undefined && type !== "category") return undoSaved(db, id);
  const q = await db.execute({ sql: "SELECT q.answer, t.merchant FROM questions q JOIN transactions t ON t.id = q.txn_id WHERE q.id = ? AND q.type = 'category'", args: [id] });
  const row = q.rows[0];
  if (!row || row["answer"] === null) return "not_answered";
  const answer = String(row["answer"]);
  const group = await db.execute({
    sql: `SELECT q.id, q.txn_id, EXISTS (SELECT 1 FROM month_runs m WHERE m.month = ${ROW_MONTH} AND m.stage = 'done') AS closed
          FROM questions q JOIN transactions t ON t.id = q.txn_id
          WHERE q.type = 'category' AND q.answer = ? AND (q.id = ? OR q.note = ?)`,
    args: [answer, id, `same merchant as question ${id}`],
  });
  if (group.rows.some((g) => Number(g["closed"]) === 1)) return "month_closed";
  for (const g of group.rows) {
    await db.execute({ sql: "UPDATE transactions SET category = NULL, subcategory = NULL, confidence = NULL, categorized_by = NULL WHERE id = ? AND categorized_by = 'owner'", args: [Number(g["txn_id"])] });
    await db.execute({ sql: "UPDATE questions SET answer = NULL, note = NULL, answered_at = NULL WHERE id = ?", args: [Number(g["id"])] });
  }
  const [category, subcategory] = answer.split(" / ");
  await db.execute({
    sql: "UPDATE rules SET active = 0 WHERE pattern = ? AND amount IS NULL AND txn_hash IS NULL AND category = ? AND subcategory = ? AND note = 'answered question' AND active = 1",
    args: [ruleNameOf(String(row["merchant"])), category ?? "", subcategory ?? ""],
  });
  return "undone";
}

/** "אחר" on a category question, then a label from the menus: the row gets that label, the question is closed. */
export async function answerWithLabel(db: Db, id: number, category: string, subcategory: string, note: string): Promise<void> {
  const q = await db.execute({ sql: "SELECT id FROM questions WHERE id = ? AND type = 'category' AND answer IS NULL", args: [id] });
  if (!q.rows[0]) throw new Error(`question ${id} not found or already answered`);
  await fileGroup(db, id, category, subcategory, `${category} / ${subcategory}`, note);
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

  // The rows this answer may change, as they are now, so ↩ ביטול can put them back (spec v11 S2).
  if (row["type"] === "unmatched_settlement" || row["type"] === "chat_match") {
    const ids = [txnId, ...(answer.startsWith("merge:") ? [Number(answer.slice(6))] : [])];
    await db.execute({ sql: "UPDATE questions SET before = ? WHERE id = ?", args: [JSON.stringify(await snapshotRows(db, ids)), id] });
  }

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
    await fileGroup(db, id, category ?? "", subcategory ?? "", answer, note ?? null);
    return;
  }
  await db.execute({
    sql: "UPDATE questions SET answer = ?, note = ?, answered_at = datetime('now') WHERE id = ?",
    args: [answer, note ?? null, id],
  });
}
