import { describe, expect, it } from "vitest";
import { detectSource, inMonth, parseExport, readRows, rowsToXlsx } from "../../src/parsers/index.js";
import { SYNTH_ACCOUNT, calRows, hapoalimAccountRows, hapoalimCardRows, isracardRows } from "../fixtures/synthetic-exports.js";

const load = (rows: ReturnType<typeof calRows>) => readRows(rowsToXlsx(rows));

describe("format detection", () => {
  it("recognizes each export by its headers", () => {
    expect(detectSource(load(calRows()))).toBe("cal");
    expect(detectSource(load(isracardRows()))).toBe("isracard");
    expect(detectSource(load(isracardRows({ creditFrame: true })))).toBe("isracard");
    expect(detectSource(load(hapoalimCardRows()))).toBe("hapoalim_card");
    expect(detectSource(load(hapoalimAccountRows()))).toBe("hapoalim_account");
    expect(detectSource([["תאריך", "משהו"], [1, 2]])).toBeNull();
  });
});

describe("cal", () => {
  const result = parseExport(rowsToXlsx(calRows()));

  it("reads every row with local calendar dates and the card last-4 from the title", () => {
    expect(result.account).toBe("1234");
    expect(result.transactions).toHaveLength(9);
    expect(result.transactions[0]).toMatchObject({ date: "2026-10-03", amount: 18, currency: "ILS", kind: "purchase", billingDate: "2026-11-10" });
    expect(result.warnings).toEqual([]);
  });

  it("flags pending rows, standing orders, installments, refunds, club rows and foreign amounts", () => {
    const kinds = result.transactions.map((t) => t.kind);
    expect(kinds).toEqual(["purchase", "pending", "standing_order", "installment", "purchase", "refund", "purchase", "purchase", "club"]);
    expect(result.transactions[1]?.provisional).toBe(true);
    expect(result.transactions[4]).toMatchObject({ originalAmount: 10.5, originalCurrency: "EUR" });
  });

  it("keeps future-billed and previous-month rows so the month filter can decide", () => {
    const october = result.transactions.filter((t) => inMonth(t, "2026-10"));
    expect(october).toHaveLength(7);
    expect(result.transactions.filter((t) => inMonth(t, "2026-09"))).toHaveLength(1);
    expect(result.transactions.filter((t) => inMonth(t, "2026-11"))).toHaveLength(1);
  });
});

describe("isracard", () => {
  it("finds the header wherever it sits and reads the billing date from the title block", () => {
    for (const creditFrame of [false, true]) {
      const r = parseExport(rowsToXlsx(isracardRows({ creditFrame })));
      expect(r.account).toBe("5678");
      expect(r.transactions).toHaveLength(5);
      expect(r.transactions[0]).toMatchObject({ date: "2026-10-02", amount: 41, billingDate: "2026-11-10", kind: "purchase", reference: "100000001" });
      expect(r.transactions.every((t) => t.provisional === creditFrame)).toBe(true);
    }
  });

  it("maps standing orders, foreign purchases, undated fee rows and refunds", () => {
    const r = parseExport(rowsToXlsx(isracardRows()));
    expect(r.transactions[1]?.kind).toBe("standing_order");
    expect(r.transactions[2]).toMatchObject({ amount: 46.3, currency: "ILS", originalAmount: 12.5, originalCurrency: "USD" });
    expect(r.transactions[3]).toMatchObject({ kind: "fee", amount: 15, date: "2026-11-10" });
    expect(r.transactions[4]).toMatchObject({ kind: "refund", amount: -20 });
  });

  it("includes the off-cycle section with its own bank charge date", () => {
    const r = parseExport(rowsToXlsx(isracardRows({ offCycle: true })));
    expect(r.transactions).toHaveLength(6);
    expect(r.transactions[5]).toMatchObject({ date: "2026-10-26", billingDate: "2026-10-26", kind: "standing_order", amount: 211.37 });
  });
});

describe("hapoalim card", () => {
  const r = parseExport(rowsToXlsx(hapoalimCardRows()));

  it("reads all sections and takes the card from the row", () => {
    expect(r.account).toBe("4321");
    expect(r.transactions).toHaveLength(6);
    expect(r.transactions.map((t) => t.currency)).toEqual(["ILS", "ILS", "ILS", "ILS", "ILS", "USD"]);
  });

  it("uses the ILS charge amount, keeps the sign, and records foreign originals", () => {
    expect(r.transactions[0]).toMatchObject({ date: "2026-10-30", amount: 15, kind: "purchase", reference: "900101", billingDate: "2026-11-02" });
    expect(r.transactions[1]).toMatchObject({ amount: -52, kind: "refund" });
    expect(r.transactions[2]?.kind).toBe("standing_order");
    expect(r.transactions[3]?.kind).toBe("installment");
    expect(r.transactions[4]).toMatchObject({ amount: 37.1, originalAmount: 10, originalCurrency: "USD" });
    expect(r.transactions[5]).toMatchObject({ amount: 120, currency: "USD" });
  });

  it("reads a fee with an empty charge and a full discount as zero, not as the purchase", () => {
    const rows = hapoalimCardRows();
    const at = rows.findIndex((row) => row[3] === "חנות חשמל בדיונית") + 1;
    // Layout with the charge column before the purchase column, as in the bank's upcoming-charges export.
    rows.splice(at, 0, [null]);
    rows.splice(at + 1, 0, ["שם כרטיס", "חיוב לתאריך", "תאריך", "שם בית עסק", "סכום חיוב בש''ח", "סכום קנייה", "אסמכתא", "סכום הנחה על העסקה", "אחוז הנחה על העסקה", "תיאור אופן ההצמדה", "מדד או שער בסיס", "המדד או השער בו בוצע החיוב השוטף בעסקה", "תאור סוג עסקת אשראי"]);
    rows.splice(at + 2, 0, ["4321", 46000, 45990, "דמי כרטיס בדיוניים", "", 9.5, "0", 9.5, 100, "ללא הצמדה", "", "", "עסקה רגילה"]);
    const fee = parseExport(rowsToXlsx(rows)).transactions.find((t) => t.merchant === "דמי כרטיס בדיוניים");
    expect(fee).toMatchObject({ amount: 0, originalAmount: null });
  });

  it("takes a discount off a filled charge, and adds the abroad block in shekels to the statement total", () => {
    const rows = hapoalimCardRows();
    const bakery = rows.find((row) => row[3] === "מאפייה בדיונית")!;
    bakery[7] = 1.5; // club discount; the charge cell still shows 15
    bakery[8] = 10;
    const domestic = rows.findIndex((row) => row[0] === "4321" && row[1] === 1234.5);
    rows.splice(domestic + 1, 0, [null], ["רכישות בחו''ל"], [acctOf(rows)], ["שם כרטיס", "חיוב קודם", "חיוב לתאריך", "מטבע"], ["4321", 37.1, 46000, 'ש"ח'], ["4321", 120, 46000, "דולר"]);
    const r = parseExport(rowsToXlsx(rows));
    expect(r.transactions.find((t) => t.merchant === "מאפייה בדיונית")).toMatchObject({ amount: 13.5, originalAmount: null });
    expect(r.statementTotal).toBe(1271.6); // 1,234.50 in Israel + 37.10 abroad in shekels; the dollar block is not shekels
  });
});

const acctOf = (rows: ReturnType<typeof hapoalimCardRows>) => rows.find((row) => typeof row[0] === "string" && row[0].startsWith("מספר חשבון"))?.[0] ?? null;

describe("hapoalim account", () => {
  const r = parseExport(rowsToXlsx(hapoalimAccountRows()));

  it("signs debits positive and credits negative", () => {
    expect(r.transactions).toHaveLength(10);
    expect(r.transactions[0]).toMatchObject({ date: "2026-10-16", amount: 4500, kind: "check" });
    expect(r.transactions[1]).toMatchObject({ amount: -250, kind: "bit" });
    expect(r.transactions[5]).toMatchObject({ amount: -12000, kind: "salary" });
  });

  it("marks every card settlement as a transfer and the rest as direct debits", () => {
    expect(r.transactions.slice(2, 5).map((t) => t.kind)).toEqual(["card_settlement", "card_settlement", "card_settlement"]);
    expect(r.transactions[6]?.kind).toBe("direct_debit");
    expect(r.transactions[8]?.kind).toBe("direct_debit");
    expect(r.transactions[9]).toMatchObject({ kind: "bit", amount: 80 });
  });

  it("never puts the account number in a merchant or warning", () => {
    const text = JSON.stringify(r);
    expect(text).not.toContain(SYNTH_ACCOUNT);
  });
});

describe("layouts seen in the November exports", () => {
  it("Cal charges export: uses the charged amount, keeps the deal amount, reads billing date and total from the title", async () => {
    const { calChargesRows } = await import("../fixtures/synthetic-exports.js");
    const r = parseExport(rowsToXlsx(calChargesRows()));
    expect(r.source).toBe("cal");
    expect(r.statementTotal).toBe(1634.24);
    expect(r.transactions.map((t) => [t.amount, t.originalAmount, t.kind])).toEqual([
      [83.7, 25, "purchase"],
      [500, 1000, "installment"],
      [50.54, null, "purchase"],
      [1000, 2000, "installment"],
    ]);
    expect(r.transactions.every((t) => t.billingDate === "2026-12-10")).toBe(true);
    expect(r.warnings).toEqual([]);
  });

  it("Isracard: skips the statement total line and types the off-cycle cash withdrawal", async () => {
    const { isracardWithCashRows } = await import("../fixtures/synthetic-exports.js");
    const r = parseExport(rowsToXlsx(isracardWithCashRows()));
    expect(r.transactions.some((t) => t.merchant.startsWith("סה"))).toBe(false);
    const cash = r.transactions.find((t) => t.merchant === "משיכת מזומנים");
    expect(cash).toMatchObject({ kind: "cash_withdrawal", amount: 1000, date: "2026-11-15", billingDate: "2026-11-16" });
  });

  it("Hapoalim account: an ATM withdrawal is a cash withdrawal", async () => {
    const { kindOfAction } = await import("../../src/parsers/index.js");
    expect(kindOfAction("משיכה מבנקט", null, false)).toBe("cash_withdrawal");
  });

  it("Cal charges export: a deal amount with an empty charge (waived fee, club cashback) is a zero row, not a warning", async () => {
    const { calChargesRows } = await import("../fixtures/synthetic-exports.js");
    const rows = calChargesRows();
    rows.splice(5, 0, [46330, "דמי כרטיס בדיוניים", 12.5, null, "רגילה", "שרותים", null]);
    const r = parseExport(rowsToXlsx(rows));
    expect(r.warnings).toEqual([]);
    expect(r.transactions.find((t) => t.merchant === "דמי כרטיס בדיוניים")).toMatchObject({ amount: 0, originalAmount: 12.5 });
  });

  it("Cal charges export: a pending purchase without a charge stays a warning, never a silent zero", async () => {
    const { calChargesRows } = await import("../fixtures/synthetic-exports.js");
    const rows = calChargesRows();
    rows.splice(5, 0, [46330, "חנות ממתינה בדיונית", 40, null, "רגילה", null, "עסקה בקליטה"]);
    const r = parseExport(rowsToXlsx(rows));
    expect(r.warnings).toHaveLength(1);
    expect(r.transactions.some((t) => t.merchant === "חנות ממתינה בדיונית")).toBe(false);
  });

  it("Hapoalim account: keeps the printed balance of every movement for the completeness gate", () => {
    const r = parseExport(rowsToXlsx(hapoalimAccountRows()));
    expect(r.transactions[0]?.balance).toBe(10000);
    expect(r.transactions.every((t) => typeof t.balance === "number")).toBe(true);
  });
});
