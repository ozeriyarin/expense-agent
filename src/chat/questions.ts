import type { Db } from "../db/client.js";
import { listOpenQuestions, questionGroup, type OpenQuestion } from "../db/questions.js";
import type { Buttons } from "../telegram/api.js";

/** Button text for the stored answer codes; labels ("block / row") show as they are. */
const OPTION_TEXT: Record<string, string> = {
  other: "אחר", cash_withdrawal: "משיכת מזומן", settlement: "תשלום כרטיס אשראי",
  separate: "לא, אלה שתי עסקאות", keep: "להשאיר (שולם מחשבון אחר)", remove: "להסיר את השורה",
};
export const optionText = (o: string) => (o.startsWith("merge:") ? "כן, אותה עסקה" : OPTION_TEXT[o] ?? o);

const money = (n: number) => `${n.toLocaleString("he-IL", { maximumFractionDigits: 2 })} ₪`;

const CHAT_MATCH_ASK: Record<string, string> = {
  near: "שורה מהצ'אט. מצאתי בקבצים תשלום דומה. אותה עסקה?",
  missing: "שורה מהצ'אט. לא מצאתי את התשלום הזה בקבצים. מה לעשות?",
};

/** "merge:<id>" shows the file row it would merge into, so the owner sees what "yes" means. */
async function optionLabel(db: Db, o: string): Promise<string> {
  if (!o.startsWith("merge:")) return optionText(o);
  const r = await db.execute({ sql: "SELECT date, merchant, amount FROM transactions WHERE id = ?", args: [Number(o.slice(6))] });
  const x = r.rows[0];
  return x ? `כן: ${x["date"]} · ${x["merchant"]} · ${money(Number(x["amount"]))}` : "כן";
}

/**
 * One Telegram message per open question: the row, a short question, and its options as buttons (`q:<id>:<option>`).
 * Used by the chat ("שאלות") and by the monthly run, which sends only its month's rows.
 */
export async function questionMessages(db: Db, onlyTxnIds?: readonly number[]): Promise<Array<{ text: string; buttons: Buttons }>> {
  const only = onlyTxnIds ? new Set(onlyTxnIds) : null;
  const out: Array<{ text: string; buttons: Buttons }> = [];
  const covered = new Set<number>();
  for (const q of await listOpenQuestions(db)) {
    if (covered.has(q.id) || (only && !only.has(q.txnId))) continue;
    const m = await questionMessage(db, q);
    for (const id of m.covers) covered.add(id);
    out.push({ text: m.text, buttons: m.buttons });
  }
  return out;
}

/** One open question as a message; `covers` is every question its answer closes (the merchant's group). */
export async function questionMessage(db: Db, q: OpenQuestion): Promise<{ text: string; buttons: Buttons; covers: number[] }> {
  const t = await db.execute({ sql: "SELECT date, merchant, amount FROM transactions WHERE id = ?", args: [q.txnId] });
  const row = t.rows[0];
  let head = row ? `${row["date"]} · ${row["merchant"]} · ${money(Number(row["amount"]))}` : `שורה ${q.txnId}`;
  let covers = [q.id];
  if (q.type === "category") {
    // One message per merchant: the answer files every row in the group (db/questions.ts, questionGroup).
    const group = await questionGroup(db, q.id);
    covers = group.map((g) => g.questionId);
    if (group.length > 1 && row) {
      const total = group.reduce((s, g) => s + g.amount, 0);
      head = `${row["merchant"]} · ${group.length} שורות · סה"כ ${money(Math.round(total * 100) / 100)}\n${group[0]!.date} עד ${group.at(-1)!.date}`;
    }
  }
  const ask = q.type === "unmatched_settlement" ? "חיוב שלא תואם אף דף כרטיס. מה זה?"
    : q.type === "chat_match" ? CHAT_MATCH_ASK[q.text] ?? "אותה עסקה?" : "לאן זה שייך?";
  const labels = await Promise.all(q.options.map((o) => optionLabel(db, o)));
  return { text: `${head}\n${ask}`, buttons: labels.map((text, i) => [{ text, data: `q:${q.id}:${i}` }]), covers };
}
