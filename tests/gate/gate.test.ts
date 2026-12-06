import { describe, expect, it } from "vitest";
import type { DedupedTransaction } from "../../src/dedup/index.js";
import type { Placement } from "../../src/export/month-sheet.js";
import { runGate, type GateInput, type Outcome } from "../../src/gate/index.js";
import type { ParseResult, Transaction } from "../../src/parsers/types.js";

// All values are invented.
let rowNo = 0;
const txn = (p: Partial<Transaction>): DedupedTransaction => ({
  source: "cal",
  account: "1234",
  date: "2026-11-05",
  billingDate: "2026-12-10",
  merchant: "חנות בדיונית",
  amount: 10,
  currency: "ILS",
  originalAmount: null,
  originalCurrency: null,
  kind: "purchase",
  reference: null,
  notes: null,
  provisional: false,
  row: ++rowNo,
  excluded: false,
  excludedReason: null,
  duplicateGroup: null,
  question: null,
  ...p,
});
const file = (source: ParseResult["source"], account: string, transactions: Transaction[], statementTotal: number | null, warnings: string[] = []): ParseResult => ({
  source,
  account,
  transactions,
  statementTotal,
  warnings,
});
const placement = (category: string, total: number): Placement => ({ category, subcategory: "שורה", row: 15, how: "existing", previousLabel: null, total });

function scenario() {
  const cardA = txn({ amount: 120.5 });
  const cardB = txn({ amount: 79.5, date: "2026-10-28", kind: "installment" }); // payment 2 of 2 of an October purchase
  const cash = txn({ source: "isracard", account: "4321", amount: 300, billingDate: "2026-11-16", kind: "cash_withdrawal" });
  const fee = txn({ source: "isracard", account: "4321", amount: 45, billingDate: "2026-12-10" });
  // Bank account, newest first: balance after each movement.
  const salary = txn({ source: "hapoalim_account", account: "account", date: "2026-11-20", amount: -5000, balance: 6000, billingDate: null, kind: "salary" });
  const settle = txn({ source: "hapoalim_account", account: "account", date: "2026-11-16", amount: 300, balance: 1000, billingDate: null, kind: "card_settlement", excluded: true, excludedReason: "card_settlement" });
  const rent = txn({ source: "hapoalim_account", account: "account", date: "2026-11-01", amount: 700, balance: 1300, billingDate: null, kind: "check" });

  const outcomes = new Map<DedupedTransaction, Outcome>([
    [cardA, { kind: "written", category: "פנאי ובילויים", subcategory: "מסעדות" }],
    [cardB, { kind: "written", category: "פנאי ובילויים", subcategory: "מסעדות" }],
    [cash, { kind: "written", category: "אחרות/חריגות", subcategory: "משיכת כסף" }],
    [fee, { kind: "written", category: "מימון ובנקים", subcategory: "דמי כרטיס אשראי" }],
    [salary, { kind: "written", category: "הכנסות", subcategory: "משכורת" }],
    [settle, { kind: "excluded", reason: "card_settlement" }],
    [rent, { kind: "written", category: "דיור", subcategory: "שכר דירה" }],
  ]);
  const input: GateInput = {
    month: "2026-11",
    files: [file("cal", "1234", [cardA, cardB], 200), file("isracard", "4321", [cash, fee], 45), file("hapoalim_account", "account", [salary, settle, rent], null)],
    rows: [cardA, cardB, cash, fee, salary, settle, rent],
    outcomes,
    placements: [placement("פנאי ובילויים", 200),placement("אחרות/חריגות", 300), placement("מימון ובנקים", 45), placement("הכנסות", 5000), placement("דיור", 700)],
  };
  return { input, cardA, cardB, cash, salary, rent };
}

const statusOf = (r: ReturnType<typeof runGate>, id: string) => r.checks.find((c) => c.id === id)?.status;

describe("completeness gate", () => {
  it("passes a complete month: off-cycle cash and an earlier purchase billed this month are fine", () => {
    const { input } = scenario();
    const r = runGate(input);
    expect(r.checks.filter((c) => c.status === "fail")).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it("a bank-card statement total covers its off-cycle rows too (a refund billed on another date)", () => {
    const { input } = scenario();
    const main = txn({ source: "hapoalim_card", account: "8765", amount: 200, billingDate: "2026-12-02" });
    const refund = txn({ source: "hapoalim_card", account: "8765", amount: -50, billingDate: "2026-11-10", kind: "refund" });
    input.files.push(file("hapoalim_card", "8765", [main, refund], 150));
    expect(statusOf(runGate(input), "statement:hapoalim_card:8765")).toBe("pass");
    input.files[input.files.length - 1] = file("hapoalim_card", "8765", [main, refund], 200);
    expect(runGate(input).checks.find((c) => c.id === "statement:hapoalim_card:8765")?.details[0]).toMatch(/rows in the file sum to 150/);
  });

  it("fails when a row of the month has no outcome", () => {
    const { input, rent } = scenario();
    input.outcomes.delete(rent);
    input.placements = input.placements.filter((p) => p.category !== "דיור");
    const r = runGate(input);
    expect(statusOf(r, "outcomes")).toBe("fail");
    expect(r.ok).toBe(false);
  });

  it("fails on an open question, and an open question can never be explained away", () => {
    const { input, rent } = scenario();
    input.outcomes.set(rent, { kind: "question", question: "check or rent?" });
    input.placements = input.placements.filter((p) => p.category !== "דיור");
    input.explained = ["open-questions"];
    const r = runGate(input);
    expect(statusOf(r, "open-questions")).toBe("fail");
    expect(r.ok).toBe(false);
  });

  it("fails when card rows do not add up to the statement, and passes once explained", () => {
    const { input } = scenario();
    input.files[0] = { ...input.files[0]!, statementTotal: 210 };
    expect(statusOf(runGate(input), "statement:cal:1234")).toBe("fail");
    input.explained = ["statement:cal:1234"];
    const r = runGate(input);
    expect(statusOf(r, "statement:cal:1234")).toBe("explained");
    expect(r.ok).toBe(true);
  });

  it("fails when a bank movement is missing from the balance chain", () => {
    const { input } = scenario();
    const bank = input.files[2]!;
    input.files[2] = { ...bank, transactions: [bank.transactions[0]!, bank.transactions[2]!] };
    expect(statusOf(runGate(input), "balance:account")).toBe("fail");
  });

  it("fails when the sheet cells do not add up to the rows written", () => {
    const { input } = scenario();
    input.placements[0] = placement("פנאי ובילויים", 120.5);
    expect(statusOf(runGate(input), "sheet-total")).toBe("fail");
  });

  it("fails when a parser skipped a row, and fails when a written row is outside the month", () => {
    const { input } = scenario();
    input.files[0] = { ...input.files[0]!, warnings: ["row 9: skipped (no amount)"] };
    const october = txn({ date: "2026-10-20", amount: 5 }); // a plain October purchase, not an installment
    input.rows.push(october);
    input.outcomes.set(october, { kind: "written", category: "פנאי ובילויים", subcategory: "מסעדות" });
    const r = runGate(input);
    expect(statusOf(r, "parser-warnings")).toBe("fail");
    expect(statusOf(r, "outcomes")).toBe("fail");
  });

  it("reports a card export without a printed total as not available, not as a failure", () => {
    const { input } = scenario();
    input.files[0] = { ...input.files[0]!, statementTotal: null };
    const r = runGate(input);
    expect(statusOf(r, "statement:cal:1234")).toBe("not_available");
  });
});
