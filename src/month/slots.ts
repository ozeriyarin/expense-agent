import type { Db } from "../db/client.js";
import { slotKey, type SlotChoices, type SlotNeed } from "../export/month-sheet.js";
import type { Buttons } from "../telegram/api.js";

/**
 * A full block in the month sheet becomes a question to the owner (decision 2026-12-06): no label is replaced without
 * him. Each option gives up one row that has no money this month, or adds the amounts to the block's שונות row.
 */

export async function slotChoices(db: Db, month: string): Promise<SlotChoices> {
  const r = await db.execute({ sql: "SELECT category, subcategory, choice FROM month_slots WHERE month = ? AND choice IS NOT NULL", args: [month] });
  return Object.fromEntries(r.rows.map((x) => [slotKey(String(x["category"]), String(x["subcategory"])), String(x["choice"])]));
}

/** Stores the open needs (options refreshed each run) and returns the ids of those still unanswered. */
export async function saveSlotNeeds(db: Db, month: string, needs: readonly SlotNeed[]): Promise<number[]> {
  const ids: number[] = [];
  for (const n of needs) {
    await db.execute({
      sql: `INSERT INTO month_slots (month, category, subcategory, total, options) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (month, category, subcategory) DO UPDATE SET total = excluded.total, options = excluded.options, choice = NULL, answered_at = NULL`,
      args: [month, n.category, n.subcategory, n.total, JSON.stringify(n.options)],
    });
    const r = await db.execute({ sql: "SELECT id FROM month_slots WHERE month = ? AND category = ? AND subcategory = ?", args: [month, n.category, n.subcategory] });
    ids.push(Number(r.rows[0]!["id"]));
  }
  return ids;
}

const optionText = (o: string) => (o.startsWith("replace:") ? `במקום: ${o.slice(8)}` : o.startsWith("merge:") ? `לצרף ל${o.slice(6)}` : o);
const money = (n: number) => `${n.toLocaleString("he-IL", { maximumFractionDigits: 2 })} ₪`;

export async function slotMessages(db: Db, ids: readonly number[]): Promise<Array<{ text: string; buttons: Buttons }>> {
  const out: Array<{ text: string; buttons: Buttons }> = [];
  for (const id of ids) {
    const r = await db.execute({ sql: "SELECT category, subcategory, total, options FROM month_slots WHERE id = ? AND choice IS NULL", args: [id] });
    const x = r.rows[0];
    if (!x) continue;
    const options = JSON.parse(String(x["options"])) as string[];
    out.push({
      text: `בבלוק ${x["category"]} אין שורה ריקה ל"${x["subcategory"]}" (${money(Number(x["total"]))}).\nאיפה לרשום? שורה שתוחלף ריקה החודש.`,
      buttons: options.map((o, i) => [{ text: optionText(o), data: `S:${id}:${i}` }]),
    });
  }
  return out;
}

/** The owner's tap. Returns the reply, or null when the question is already answered. */
export async function answerSlot(db: Db, id: number, optionIndex: number): Promise<string | null> {
  const r = await db.execute({ sql: "SELECT month, subcategory, options FROM month_slots WHERE id = ? AND choice IS NULL", args: [id] });
  const x = r.rows[0];
  const choice = x ? (JSON.parse(String(x["options"])) as string[])[optionIndex] : undefined;
  if (!x || !choice) return null;
  await db.execute({ sql: "UPDATE month_slots SET choice = ?, answered_at = datetime('now') WHERE id = ?", args: [choice, id] });
  const open = await db.execute({ sql: "SELECT COUNT(*) AS n FROM month_slots WHERE month = ? AND choice IS NULL", args: [String(x["month"])] });
  const left = Number(open.rows[0]!["n"]);
  return `${x["subcategory"]}: ${optionText(choice)} ✓${left ? "" : `\nאפשר להריץ שוב את ${String(x["month"])}.`}`;
}
