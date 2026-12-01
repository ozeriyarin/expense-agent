import { describe, expect, it } from "vitest";
import { active, dedup } from "../../src/dedup/index.js";
import type { Transaction } from "../../src/parsers/types.js";

const base: Transaction = {
  source: "cal", account: "1234", date: "2026-10-03", billingDate: null, merchant: "קפה דמיוני", amount: 18, currency: "ILS",
  originalAmount: null, originalCurrency: null, kind: "purchase", reference: null, notes: null, provisional: false, row: 1,
};
const tx = (over: Partial<Transaction>): Transaction => ({ ...base, ...over });

describe("dedup (v2-parsers criterion 8)", () => {
  it("drops a pending row that matches a posted row and keeps a pending row that does not", () => {
    const r = dedup([tx({ row: 1 }), tx({ row: 2, kind: "pending", provisional: true }), tx({ row: 3, kind: "pending", merchant: "אחר", provisional: true })]);
    expect(r.rows.map((x) => x.excludedReason)).toEqual([null, "pending_duplicate", null]);
    expect(r.stats.pendingDropped).toBe(1);
    expect(active(r)).toHaveLength(2);
  });

  it("marks bank card settlements as excluded transfers", () => {
    const r = dedup([tx({ source: "hapoalim_account", account: "account", kind: "card_settlement", merchant: "ישראכרט", amount: 887.88 })]);
    expect(r.rows[0]).toMatchObject({ excluded: true, excludedReason: "card_settlement" });
    expect(r.stats.settlements).toBe(1);
  });

  it("keeps true duplicates and flags them with a shared group", () => {
    const r = dedup([tx({ row: 1 }), tx({ row: 2 }), tx({ row: 3, amount: 19 })]);
    expect(active(r)).toHaveLength(3);
    expect(r.rows[0]?.duplicateGroup).toBe(r.rows[1]?.duplicateGroup);
    expect(r.rows[0]?.duplicateGroup).not.toBeNull();
    expect(r.rows[2]?.duplicateGroup).toBeNull();
    expect(r.stats.duplicateGroups).toBe(1);
  });

  it("does not merge rows across different cards or sources", () => {
    const r = dedup([tx({ account: "1234" }), tx({ account: "5678", source: "isracard" })]);
    expect(r.stats.duplicateGroups).toBe(0);
  });

  it("accepts settlements that match a statement total (within 1.5 ILS) and questions the rest", () => {
    const settle = (amount: number, row: number) => tx({ source: "hapoalim_account", account: "account", kind: "card_settlement", merchant: "ישראכרט", amount, row });
    const diners = tx({ source: "hapoalim_account", account: "account", kind: "card_settlement", merchant: "דיינרס קלוב יש", amount: 10068.4, row: 4 });
    const r = dedup([settle(887.88, 1), settle(1000, 2), settle(179.59, 3), diners], { statementTotals: [{ source: "isracard", total: 887.88 }, { source: "isracard", total: 178.41 }] });
    expect(r.rows.map((x) => x.question?.type ?? null)).toEqual([null, "unmatched_settlement", null, null]);
    expect(r.rows.every((x) => x.excluded)).toBe(true);
    expect(r.stats.questions).toBe(1);
    expect(r.rows[1]?.question?.options).toEqual(["cash_withdrawal", "settlement", "other"]);
    expect(dedup([settle(1000, 1)]).stats.questions).toBe(0); // no statements known: accept silently
  });

  it("treats a bank debit that settles an off-cycle card charge (cash withdrawal) as a settlement, with no question", () => {
    const cash = tx({ source: "isracard", account: "7044", kind: "cash_withdrawal", merchant: "משיכת מזומנים", amount: 1000, date: "2026-11-15", billingDate: "2026-11-16", row: 1 });
    const bank = tx({ source: "hapoalim_account", account: "account", kind: "card_settlement", merchant: 'ישראכרט בע"מ', amount: 1000, date: "2026-11-16", row: 2 });
    const r = dedup([cash, bank], { statementTotals: [{ source: "isracard", total: 802.93 }] });
    expect(r.stats.questions).toBe(0);
    expect(r.rows.map((x) => [x.kind, x.excluded])).toEqual([["cash_withdrawal", false], ["card_settlement", true]]);
  });

  it("reports validation problems by row without dropping the row", () => {
    const r = dedup([tx({ date: "3/10/2026", amount: Number.NaN, merchant: " " })]);
    expect(r.rows).toHaveLength(1);
    expect(r.problems).toEqual(["cal row 1: invalid date", "cal row 1: invalid amount", "cal row 1: empty merchant"]);
  });
});
