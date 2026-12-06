import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { Db } from "../db/client.js";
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

/** The month to remind about, from the 1st on, until a reminder for it went out. */
export async function reminderDue(db: Db, today: string): Promise<string | null> {
  const month = previousMonth(today);
  const r = await db.execute({ sql: "SELECT 1 FROM chat_state WHERE chat_id = 'system' AND key = ?", args: [`reminded:${month}`] });
  return r.rows.length ? null : month;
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
export function saveUpload(exportsRoot: string, month: string, fileName: string, bytes: Uint8Array): { saved: string; count: number } | { refused: string } {
  if (extname(fileName).toLowerCase() !== ".xlsx") return { refused: "אני מקבל רק קבצי xlsx כמו שהבנק וחברות האשראי מורידים." };
  if (bytes.length > MAX_BYTES) return { refused: "הקובץ גדול מ-5MB, זה לא נראה כמו ייצוא של חודש." };
  const dir = join(exportsRoot, month);
  mkdirSync(dir, { recursive: true });
  const existing = new Set(readdirSync(dir));
  const stem = stemOf(fileName);
  let name = `${stem}.xlsx`;
  for (let i = 2; existing.has(name); i++) {
    if (i > 200) return { refused: "יש כבר יותר מדי קבצים בשם הזה לחודש הזה." };
    name = `${stem} (${i}).xlsx`;
  }
  writeFileSync(join(dir, name), bytes);
  return { saved: name, count: readdirSync(dir).filter((f) => extname(f).toLowerCase() === ".xlsx").length };
}
