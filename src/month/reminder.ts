import { basename, extname, posix } from "node:path";
import type { Db } from "../db/client.js";
import type { Store } from "../store/index.js";
import { HEBREW_MONTHS } from "../eval/truth.js";

/**
 * Milestone 6 (decision 2026-12-03): on the 1st the bot reminds the owner to send the exports of the month that just
 * ended; files sent to the bot land in the exports folder, and one tap runs the month.
 */

export const EXPORTS_ASKED = [
  "כאל (פירוט חיובים)",
  "ישראכרט (כל הכרטיסים)",
  "דיינרס",
  "כרטיס הפועלים (חיובים קודמים)",
  "עו\"ש הפועלים (תנועות החודש)",
];
const MAX_BYTES = 5 * 1024 * 1024;

export const monthName = (month: string) => `${HEBREW_MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

/** The month that ended before `today` (YYYY-MM-DD). */
export function previousMonth(today: string): string {
  const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** Days 1-3 only: a bot started later in the month must not ask for files of a month long since handled. */
export const REMIND_LAST_DAY = 3;

/** The month to remind about on days 1-3, until a reminder went out or the month has a run (bug 2026-12-07). */
export async function reminderDue(db: Db, today: string): Promise<string | null> {
  if (Number(today.slice(8, 10)) > REMIND_LAST_DAY) return null;
  const month = previousMonth(today);
  const r = await db.execute({ sql: "SELECT 1 FROM chat_state WHERE chat_id = 'system' AND key = ?", args: [`reminded:${month}`] });
  if (r.rows.length) return null;
  const run = await db.execute({ sql: "SELECT 1 FROM month_runs WHERE month = ?", args: [month] });
  return run.rows.length ? null : month;
}

export async function markReminded(db: Db, month: string): Promise<void> {
  await db.execute({
    sql: "INSERT INTO chat_state (chat_id, key, value, updated_at) VALUES ('system', ?, '1', datetime('now')) ON CONFLICT (chat_id, key) DO NOTHING",
    args: [`reminded:${month}`],
  });
}

export function reminderText(month: string): string {
  return [
    `${monthName(month)} הסתיים 🗓️`,
    "שלחו לי כאן את הקבצים (xlsx), כל אחד כקובץ:",
    ...EXPORTS_ASKED.map((e) => `• ${e}`),
    "כשסיימתם, לחצו ▶ והחודש ירוץ: שאלות, בדיקת שלמות ועותק לבדיקה.",
  ].join("\n");
}

/** The file's name without folders or odd characters, cut short, always ending in .xlsx. */
const stemOf = (name: string) => basename(name, extname(name)).replace(/[^\p{L}\p{N} ._-]/gu, "_").slice(0, 70) || "export";

/**
 * Saves an export sent in the chat under exports/<month>/. Only .xlsx up to 5 MB; an existing name gets a number.
 * Returns the saved name and how many files that month's folder now holds, or a refusal in Hebrew.
 */
export async function saveUpload(exports: Store, month: string, fileName: string, bytes: Uint8Array): Promise<{ saved: string; count: number } | { refused: string }> {
  if (extname(fileName).toLowerCase() !== ".xlsx") return { refused: "אני מקבל רק קבצי xlsx כמו שהבנק וחברות האשראי מורידים." };
  if (bytes.length > MAX_BYTES) return { refused: "הקובץ גדול מ-5MB, זה לא נראה כמו ייצוא של חודש." };
  const existing = new Set((await exports.list(month)).map((k) => posix.basename(k)));
  const stem = stemOf(fileName);
  let name = `${stem}.xlsx`;
  for (let i = 2; existing.has(name); i++) {
    if (i > 200) return { refused: "יש כבר יותר מדי קבצים בשם הזה לחודש הזה." };
    name = `${stem} (${i}).xlsx`;
  }
  await exports.write(`${month}/${name}`, bytes);
  return { saved: name, count: (await exports.list(month)).filter((k) => extname(k).toLowerCase() === ".xlsx").length };
}
