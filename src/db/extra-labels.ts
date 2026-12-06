import type { Taxonomy } from "../categorize/taxonomy.js";
import type { Db } from "./client.js";

/**
 * Labels made with ➕ שורה חדשה before their month closes (spec v6-deploy D10). Stored so a restart keeps them in the
 * menus; ✓ on the month clears them, because from then on the sheet has the row and the taxonomy reads it there.
 */
export interface ExtraLabel { category: string; label: string; month: string; createdBy: string }

/** Saves the label under the month of the row whose question it answered. */
export async function saveExtraLabel(db: Db, questionId: number, category: string, label: string, createdBy: string): Promise<void> {
  await db.execute({
    sql: `INSERT OR IGNORE INTO extra_labels (category, label, month, created_by)
          SELECT ?, ?, substr(t.date, 1, 7), ? FROM questions q JOIN transactions t ON t.id = q.txn_id WHERE q.id = ?`,
    args: [category, label, createdBy, questionId],
  });
}

export async function loadExtraLabels(db: Db): Promise<ExtraLabel[]> {
  const r = await db.execute("SELECT category, label, month, created_by FROM extra_labels ORDER BY created_at, rowid");
  return r.rows.map((x) => ({ category: String(x["category"]), label: String(x["label"]), month: String(x["month"]), createdBy: String(x["created_by"]) }));
}

export async function clearExtraLabels(db: Db, month: string): Promise<void> {
  await db.execute({ sql: "DELETE FROM extra_labels WHERE month = ?", args: [month] });
}

/** Adds stored labels the taxonomy does not have yet, at the end of their category (menu buttons use positions). */
export function mergeExtraLabels(taxonomy: Taxonomy, labels: readonly ExtraLabel[]): Taxonomy {
  for (const l of labels) {
    const list = (taxonomy[l.category] ??= []);
    if (!list.includes(l.label)) list.push(l.label);
  }
  return taxonomy;
}
