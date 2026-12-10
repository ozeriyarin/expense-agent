import type { Db } from "../db/client.js";

export type PendingKind = "add_row" | "correction" | "fix" | "fix_pick";

/** Chat memory that expires: returns the value only if it was written within `maxMinutes`. */
export async function getState<T>(db: Db, chatId: number, key: string, maxMinutes: number): Promise<T | null> {
  const r = await db.execute({
    sql: "SELECT value FROM chat_state WHERE chat_id = ? AND key = ? AND updated_at >= datetime('now', ?)",
    args: [String(chatId), key, `-${maxMinutes} minutes`],
  });
  return r.rows[0] ? (JSON.parse(String(r.rows[0]["value"])) as T) : null;
}

export async function setState(db: Db, chatId: number, key: string, value: unknown): Promise<void> {
  await db.execute({
    sql: "INSERT INTO chat_state (chat_id, key, value, updated_at) VALUES (?, ?, ?, datetime('now')) ON CONFLICT (chat_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    args: [String(chatId), key, JSON.stringify(value)],
  });
}

/** Reads and deletes in one statement when the stored `id` matches, so a double tap or an older message never acts twice. */
export async function takeState<T>(db: Db, chatId: number, key: string, id: string, maxMinutes: number): Promise<T | null> {
  const r = await db.execute({
    sql: "DELETE FROM chat_state WHERE chat_id = ? AND key = ? AND json_extract(value, '$.id') = ? AND updated_at >= datetime('now', ?) RETURNING value",
    args: [String(chatId), key, id, `-${maxMinutes} minutes`],
  });
  return r.rows[0] ? (JSON.parse(String(r.rows[0]["value"])) as T) : null;
}

export async function clearState(db: Db, chatId: number, key: string): Promise<void> {
  await db.execute({ sql: "DELETE FROM chat_state WHERE chat_id = ? AND key = ?", args: [String(chatId), key] });
}

export interface ChatTxn { id: number; date: string; description: string; amount: number; category: string; subcategory: string }

const chatTxn = (row: Record<string, unknown>): ChatTxn => ({
  id: Number(row["id"]), date: String(row["date"]), description: String(row["merchant"]), amount: Number(row["amount"]),
  category: String(row["category"] ?? ""), subcategory: String(row["subcategory"] ?? ""),
});

/** The rows this chat added lately, newest first: what a "fix" message can mean. */
export async function recentChatRows(db: Db, user: string, limit = 5, days = 14): Promise<ChatTxn[]> {
  const r = await db.execute({
    sql: `SELECT id, date, merchant, amount, category, subcategory FROM transactions
          WHERE source = 'chat' AND ${LIVE} AND categorized_by = ? AND created_at >= datetime('now', ?) ORDER BY id DESC LIMIT ?`,
    args: [`chat:${user}`, `-${days} days`, limit],
  });
  return r.rows.map((row) => chatTxn(row as Record<string, unknown>));
}

/**
 * Cash in chat is kept for the owner's information only: the ATM withdrawal in the files is the expense
 * (decision 2026-12-03), so a cash row is stored excluded with this reason and never reaches a total or the sheet.
 */
export const CASH_INFO = "cash_info_only";
/** Chat rows the owner can still see and edit: counted ones and cash rows kept for information. */
const LIVE = `(excluded = 0 OR excluded_reason = '${CASH_INFO}')`;

/** A live chat row; bank and card rows are never returned, so the edit buttons can only touch chat rows. */
export async function chatRowById(db: Db, txnId: number): Promise<ChatTxn | null> {
  const r = await db.execute({ sql: `SELECT id, date, merchant, amount, category, subcategory FROM transactions WHERE id = ? AND source = 'chat' AND ${LIVE}`, args: [txnId] });
  return r.rows[0] ? chatTxn(r.rows[0] as Record<string, unknown>) : null;
}

/** Changes a chat row's amount (keeping its sign: money in stays negative) and optionally its date. */
export async function updateChatRow(db: Db, txnId: number, change: { amount?: number; date?: string }): Promise<void> {
  if (change.amount !== undefined) await db.execute({ sql: "UPDATE transactions SET amount = CASE WHEN amount < 0 THEN -? ELSE ? END WHERE id = ? AND source = 'chat'", args: [change.amount, change.amount, txnId] });
  if (change.date !== undefined) await db.execute({ sql: "UPDATE transactions SET date = ? WHERE id = ? AND source = 'chat'", args: [change.date, txnId] });
}

/** Removing a chat row excludes it (kept for the record, never counted), it is not deleted. */
export async function excludeChatRow(db: Db, txnId: number, user: string): Promise<void> {
  await db.execute({ sql: "UPDATE transactions SET excluded = 1, excluded_reason = ? WHERE id = ? AND source = 'chat'", args: [`removed in chat by ${user}`, txnId] });
}

export interface Pending<P = Record<string, unknown>> {
  id: number;
  chatId: number;
  user: string;
  kind: PendingKind;
  payload: P;
  done: boolean;
}

export async function createPending(db: Db, chatId: number, user: string, kind: PendingKind, payload: unknown): Promise<number> {
  const r = await db.execute({ sql: "INSERT INTO chat_pending (chat_id, user_name, kind, payload) VALUES (?, ?, ?, ?)", args: [String(chatId), user, kind, JSON.stringify(payload)] });
  return Number(r.lastInsertRowid);
}

export async function getPending<P>(db: Db, id: number): Promise<Pending<P> | null> {
  const r = await db.execute({ sql: "SELECT id, chat_id, user_name, kind, payload, done_at FROM chat_pending WHERE id = ?", args: [id] });
  const row = r.rows[0];
  if (!row) return null;
  return {
    id: Number(row["id"]),
    chatId: Number(row["chat_id"]),
    user: String(row["user_name"]),
    kind: String(row["kind"]) as PendingKind,
    payload: JSON.parse(String(row["payload"])) as P,
    done: row["done_at"] !== null,
  };
}

export async function updatePending(db: Db, id: number, payload: unknown): Promise<void> {
  await db.execute({ sql: "UPDATE chat_pending SET payload = ? WHERE id = ? AND done_at IS NULL", args: [JSON.stringify(payload), id] });
}

export async function finishPending(db: Db, id: number): Promise<void> {
  await db.execute({ sql: "UPDATE chat_pending SET done_at = datetime('now') WHERE id = ?", args: [id] });
}

export interface ChatRow {
  date: string;
  amount: number;
  direction: "out" | "in";
  description: string;
  method: "cash" | "bit" | "paybox" | "other";
  category: string;
  subcategory: string;
}

/** A confirmed chat row. Money in is negative, as in every other source. */
export async function insertChatRow(db: Db, pendingId: number, row: ChatRow, user: string): Promise<number> {
  const kind = row.method === "bit" || row.method === "paybox" ? "bit" : row.direction === "in" ? "unknown" : "purchase";
  const r = await db.execute({
    sql: `INSERT INTO transactions (txn_hash, source, account, date, merchant, amount, currency, kind, notes, category, subcategory, confidence, categorized_by, excluded, excluded_reason)
          VALUES (?, 'chat', ?, ?, ?, ?, 'ILS', ?, ?, ?, ?, 1, ?, ?, ?)`,
    args: [`chat:${pendingId}`, row.method, row.date, row.description, row.direction === "in" ? -row.amount : row.amount, kind, `chat by ${user}`, row.category, row.subcategory, `chat:${user}`, row.method === "cash" ? 1 : 0, row.method === "cash" ? CASH_INFO : null],
  });
  return Number(r.lastInsertRowid);
}

export interface Candidate {
  id: number;
  txnHash: string;
  date: string;
  merchant: string;
  amount: number;
  category: string | null;
  subcategory: string | null;
  /** Its month is closed (✓): shown, but the sheet is the place to change it (spec v11 S3). */
  closed?: boolean;
}

/**
 * Where a correction looks back from (spec v11 S3, owner's option a): the start of the oldest month with rows that
 * is not closed (✓), and never less than `days` days.
 */
export async function correctionStart(db: Db, today: string, days = 60): Promise<string> {
  const r = await db.execute(`SELECT MIN(substr(t.date, 1, 7)) AS m FROM transactions t
    WHERE t.excluded = 0 AND NOT EXISTS (SELECT 1 FROM month_runs m WHERE m.month = substr(t.date, 1, 7) AND m.stage = 'done')`);
  const floor = String((await db.execute({ sql: "SELECT date(?, ?) AS d", args: [today, `-${days} days`] })).rows[0]!["d"]);
  const open = r.rows[0]?.["m"];
  return typeof open === "string" && `${open}-01` < floor ? `${open}-01` : floor;
}

/** At most this many rows; the picker shows them 6 at a time behind "📋 עוד". */
export const CANDIDATE_LIMIT = 30;

/** Rows a correction can mean: same amount (either sign) and/or merchant words, since `correctionStart`. */
export async function findCandidates(db: Db, filter: { amount: number | null; words: string | null; date: string | null }, today: string, days = 60): Promise<Candidate[]> {
  if (filter.amount === null && !filter.words) return [];
  const where = ["excluded = 0", "date >= ?", "date <= ?"];
  const args: Array<string | number> = [await correctionStart(db, today, days), today];
  if (filter.amount !== null) { where.push("abs(abs(amount) - ?) < 0.005"); args.push(Math.abs(filter.amount)); }
  if (filter.words) { where.push("merchant LIKE ?"); args.push(`%${filter.words.trim()}%`); }
  if (filter.date) { where.push("date = ?"); args.push(filter.date); }
  const r = await db.execute({
    sql: `SELECT id, txn_hash, date, merchant, amount, category, subcategory,
                 EXISTS (SELECT 1 FROM month_runs m WHERE m.month = substr(transactions.date, 1, 7) AND m.stage = 'done') AS closed
          FROM transactions WHERE ${where.join(" AND ")} ORDER BY date DESC, id DESC LIMIT ${CANDIDATE_LIMIT}`,
    args,
  });
  return r.rows.map((row) => ({
    closed: Number(row["closed"]) === 1,
    id: Number(row["id"]),
    txnHash: String(row["txn_hash"]),
    date: String(row["date"]),
    merchant: String(row["merchant"]),
    amount: Number(row["amount"]),
    category: row["category"] === null ? null : String(row["category"]),
    subcategory: row["subcategory"] === null ? null : String(row["subcategory"]),
  }));
}

export async function setCategory(db: Db, txnId: number, category: string, subcategory: string, user: string): Promise<void> {
  await db.execute({
    sql: "UPDATE transactions SET category = ?, subcategory = ?, confidence = 1, categorized_by = ? WHERE id = ?",
    args: [category, subcategory, `owner:${user}`, txnId],
  });
}

export interface SpendingFilter {
  from: string;
  to: string;
  category: string | null;
  subcategory: string | null;
  merchantWords: string | null;
}

export interface Spending {
  total: number;
  rows: number;
  top: Array<{ label: string; total: number }>;
}

/** Numbers come from SQL only. Income is summed as positive money in; everything else as money out. */
export async function spending(db: Db, f: SpendingFilter): Promise<Spending> {
  const where = ["excluded = 0", "category IS NOT NULL", "category <> ''", "date >= ?", "date <= ?"];
  const args: Array<string | number> = [f.from, f.to];
  if (f.category) { where.push("category = ?"); args.push(f.category); }
  if (f.subcategory) { where.push("subcategory = ?"); args.push(f.subcategory); }
  if (f.merchantWords) { where.push("merchant LIKE ?"); args.push(`%${f.merchantWords.trim()}%`); }
  const value = "CASE WHEN category = 'הכנסות' THEN -amount ELSE amount END";
  const byLabel = f.subcategory || f.merchantWords ? "merchant" : f.category ? "subcategory" : "category";
  const r = await db.execute({
    sql: `SELECT ${byLabel} AS label, SUM(${value}) AS total, COUNT(*) AS n FROM transactions WHERE ${where.join(" AND ")} GROUP BY ${byLabel} ORDER BY total DESC`,
    args,
  });
  const lines = r.rows.map((row) => ({ label: String(row["label"]), total: Math.round(Number(row["total"]) * 100) / 100, n: Number(row["n"]) }));
  const total = Math.round(lines.reduce((s, l) => s + l.total, 0) * 100) / 100;
  return { total, rows: lines.reduce((s, l) => s + l.n, 0), top: lines.slice(0, 5).map(({ label, total: t }) => ({ label, total: t })) };
}
