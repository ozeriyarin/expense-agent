import { describe, expect, it } from "vitest";
import { openDb } from "../../src/db/client.js";
import { clearExtraLabels, loadExtraLabels, mergeExtraLabels, saveExtraLabel } from "../../src/db/extra-labels.js";

// Synthetic labels and rows only.
async function withQuestion(date: string) {
  const db = await openDb(":memory:");
  await db.execute({
    sql: `INSERT INTO transactions (txn_hash, source, account, date, merchant, amount, currency, kind)
          VALUES (?, 'cal', '1234', ?, 'חנות', 10, 'ILS', 'purchase')`,
    args: [`h-${date}`, date],
  });
  await db.execute("INSERT INTO questions (txn_id, type, text, options) VALUES (1, 'category', 'Unsure', '[]')");
  return db;
}

describe("➕ labels kept across restarts (spec v6 D10)", () => {
  it("saves once per month, clears only the approved month", async () => {
    const db = await withQuestion("2026-11-14");
    await saveExtraLabel(db, 1, "פנאי", "השכרת רכב", "telegram:a");
    await saveExtraLabel(db, 1, "פנאי", "השכרת רכב", "telegram:b"); // same label, same month: one row
    await db.execute("INSERT INTO extra_labels (category, label, month, created_by) VALUES ('אחרות', 'פרחים', '2026-12', 'telegram:a')");
    expect((await loadExtraLabels(db)).map((l) => `${l.month} ${l.label}`)).toEqual(["2026-11 השכרת רכב", "2026-12 פרחים"]);
    await clearExtraLabels(db, "2026-11");
    expect((await loadExtraLabels(db)).map((l) => l.label)).toEqual(["פרחים"]);
  });

  it("merge appends new labels at the end of their block and skips known ones", () => {
    const taxonomy = { פנאי: ["בתי קפה", "מסעדות"] };
    const merged = mergeExtraLabels(taxonomy, [
      { category: "פנאי", label: "השכרת רכב", month: "2026-11", createdBy: "x" },
      { category: "פנאי", label: "בתי קפה", month: "2026-11", createdBy: "x" },
      { category: "אחרות", label: "פרחים", month: "2026-11", createdBy: "x" },
    ]);
    expect(merged).toEqual({ פנאי: ["בתי קפה", "מסעדות", "השכרת רכב"], אחרות: ["פרחים"] });
  });
});
