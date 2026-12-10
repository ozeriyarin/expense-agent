import { describe, expect, it } from "vitest";
import { questionMessages } from "../../src/chat/questions.js";
import { openDb } from "../../src/db/client.js";
import { answerQuestion, answerWithLabel, canUndo, listOpenQuestions, ruleNameOf, undoAnswer } from "../../src/db/questions.js";
import { matchRule } from "../../src/categorize/rules.js";
import { loadRules } from "../../src/db/rules.js";

// Synthetic only: invented merchants, amounts and labels.
const FUN = "פנאי ובילויים";
const SUPER = "סופר, מזון ופארם";

async function setup() {
  const db = await openDb(":memory:");
  const ask = async (hash: string, merchant: string, date: string, amount: number, kind = "purchase") => {
    const t = await db.execute({
      sql: "INSERT INTO transactions (txn_hash, source, account, date, merchant, amount, currency, kind) VALUES (?, 'isracard', 'x', ?, ?, ?, 'ILS', ?)",
      args: [hash, date, merchant, amount, kind],
    });
    await db.execute({
      sql: "INSERT INTO questions (txn_id, type, text, options) VALUES (?, 'category', 'Unsure', ?)",
      args: [Number(t.lastInsertRowid), JSON.stringify([`${SUPER} / מכולת`, "other"])],
    });
  };
  const rows = async () => (await db.execute("SELECT txn_hash, category, subcategory, categorized_by FROM transactions ORDER BY id")).rows.map((r) => [r["txn_hash"], r["subcategory"], r["categorized_by"]]);
  return { db, ask, rows };
}

describe("one question per merchant", () => {
  it("one message for a merchant's rows; one tap files them all and saves a rule", async () => {
    const { db, ask, rows } = await setup();
    await ask("a1", "מכולת בדיונית", "2026-06-02", 30);
    await ask("a2", "מכולת בדיונית", "2026-06-20", 45.5);
    await ask("b1", "חנות אחרת", "2026-06-05", 10);
    const messages = await questionMessages(db);
    expect(messages).toHaveLength(2);
    expect(messages[0]!.text).toContain("מכולת בדיונית · 2 שורות");
    expect(messages[0]!.text).toContain("2026-06-02 עד 2026-06-20");

    const [first] = await listOpenQuestions(db);
    await answerQuestion(db, first!.id, `${SUPER} / מכולת`, "telegram:owner");
    expect(await rows()).toEqual([["a1", "מכולת", "owner"], ["a2", "מכולת", "owner"], ["b1", null, null]]);
    expect(await listOpenQuestions(db)).toHaveLength(1);
    expect(await loadRules(db)).toEqual([expect.objectContaining({ pattern: "מכולת בדיונית", amount: null, subcategory: "מכולת", createdBy: "telegram:owner" })]);
  });

  it("foreign 'TOWN ~OPERATOR' names group and learn on the operator, so every town is filed next time", async () => {
    const { db, ask, rows } = await setup();
    await ask("g1", "TOWN A ~SYNTH ROAD SA", "2026-07-03", 2.5);
    await ask("g2", "TOWN B ~SYNTH ROAD SA", "2026-07-04", 3);
    expect(await questionMessages(db)).toHaveLength(1);
    const [first] = await listOpenQuestions(db);
    await answerQuestion(db, first!.id, `${SUPER} / מכולת`, "telegram:owner");
    expect(await rows()).toEqual([["g1", "מכולת", "owner"], ["g2", "מכולת", "owner"]]);
    const rules = await loadRules(db);
    expect(rules).toEqual([expect.objectContaining({ pattern: "SYNTH ROAD SA" })]);
    expect(matchRule(rules, { merchant: "TOWN C ~SYNTH ROAD SA", amount: 4, txnHash: "x" })?.subcategory).toBe("מכולת");
    expect(ruleNameOf("מכולת בדיונית")).toBe("מכולת בדיונית");
    expect(ruleNameOf("TOWN ~SHOP")).toBe("TOWN ~SHOP"); // too short to stand alone
    expect(await undoAnswer(db, first!.id)).toBe("undone");
    expect(await loadRules(db)).toEqual([]); // undo finds the operator rule too
  });

  it("the label menus (אחר) file the group too", async () => {
    const { db, ask, rows } = await setup();
    await ask("a1", "מקום בדיוני", "2026-06-02", 50);
    await ask("a2", "מקום בדיוני", "2026-06-03", 60);
    const [first] = await listOpenQuestions(db);
    await answerWithLabel(db, first!.id, FUN, "בתי קפה", "telegram:owner");
    expect(await rows()).toEqual([["a1", "בתי קפה", "owner"], ["a2", "בתי קפה", "owner"]]);
    expect(await loadRules(db)).toHaveLength(1);
  });

  it("Bit transfers stay one question per row and make no rule", async () => {
    const { db, ask, rows } = await setup();
    await ask("t1", "העברה בביט", "2026-06-02", 100, "bit");
    await ask("t2", "העברה בביט", "2026-06-09", 40, "bit");
    expect(await questionMessages(db)).toHaveLength(2);
    const [first] = await listOpenQuestions(db);
    await answerQuestion(db, first!.id, `${SUPER} / מכולת`);
    expect(await rows()).toEqual([["t1", "מכולת", "owner"], ["t2", null, null]]);
    expect(await loadRules(db)).toEqual([]);
  });

  it("undo reopens the whole merchant group, and is refused once the month is closed", async () => {
    const { db, ask, rows } = await setup();
    await ask("a1", "מכולת בדיונית", "2026-06-02", 30);
    await ask("a2", "מכולת בדיונית", "2026-06-20", 45.5);
    const [first] = await listOpenQuestions(db);
    await answerQuestion(db, first!.id, `${SUPER} / מכולת`, "telegram:owner");
    expect(await undoAnswer(db, first!.id)).toBe("undone");
    expect(await rows()).toEqual([["a1", null, null], ["a2", null, null]]);
    expect(await listOpenQuestions(db)).toHaveLength(2);
    expect(await loadRules(db)).toEqual([]);
    expect(await undoAnswer(db, first!.id)).toBe("not_answered");

    await answerQuestion(db, first!.id, `${SUPER} / מכולת`);
    await db.execute("INSERT INTO month_runs (month, stage) VALUES ('2026-06', 'done')");
    expect(await undoAnswer(db, first!.id)).toBe("month_closed");
    expect(await rows()).toEqual([["a1", "מכולת", "owner"], ["a2", "מכולת", "owner"]]);
  });

  it("settlement and same-payment answers undo back to the rows as they were (spec v11 S2)", async () => {
    const { db } = await setup();
    const all = async () => (await db.execute("SELECT id, kind, excluded, excluded_reason, category, subcategory, confidence, categorized_by FROM transactions ORDER BY id")).rows.map((r) => ({ ...r }));
    const insert = async (hash: string, source: string, amount: number, extra = "") => Number((await db.execute({
      sql: `INSERT INTO transactions (txn_hash, source, account, date, merchant, amount, currency, kind, excluded, excluded_reason, category, subcategory, categorized_by) VALUES (?, ?, 'x', '2026-07-03', 'בדיוני', ?, 'ILS', 'transfer', ?, ?, ?, ?, ?)`,
      args: extra === "chat" ? [hash, source, amount, 0, null, FUN, "קולנוע", "chat:owner"] : [hash, source, amount, 1, "settlement", null, null, null],
    })).lastInsertRowid);
    const settle = await insert("s1", "bank", 500);
    const chat = await insert("c1", "chat", 40, "chat");
    const file = await insert("f1", "isracard", 40);
    const q = async (txn: number, type: string, options: string[]) => Number((await db.execute({ sql: "INSERT INTO questions (txn_id, type, text, options) VALUES (?, ?, 't', ?)", args: [txn, type, JSON.stringify(options)] })).lastInsertRowid);
    const qs = await q(settle, "unmatched_settlement", ["settlement", "cash_withdrawal", "other"]);
    const qm = await q(chat, "chat_match", [`merge:${file}`, "separate", "keep", "remove"]);
    const before = await all();

    await answerQuestion(db, qs, "cash_withdrawal");
    await answerQuestion(db, qm, `merge:${file}`);
    expect(await all()).not.toEqual(before);
    expect(await canUndo(db, qs)).toBe(true);
    expect(await undoAnswer(db, qs)).toBe("undone");
    expect(await undoAnswer(db, qm)).toBe("undone");
    expect(await all()).toEqual(before);
    expect((await listOpenQuestions(db)).map((x) => x.id).sort()).toEqual([qs, qm].sort());

    await answerQuestion(db, qm, "remove");
    await db.execute("INSERT INTO month_runs (month, stage) VALUES ('2026-07', 'done')");
    expect(await undoAnswer(db, qm)).toBe("month_closed");
    await db.execute("UPDATE questions SET before = NULL WHERE id = ?", [qm]);
    expect(await canUndo(db, qm)).toBe(false); // answered before v11: nothing saved
    expect(await undoAnswer(db, qm)).toBe("no_undo");
  });

  it("a refund is not grouped with purchases and makes no expense rule", async () => {
    const { db, ask, rows } = await setup();
    await ask("p1", "חנות בדיונית", "2026-06-02", 80);
    await ask("r1", "חנות בדיונית", "2026-06-04", -80, "refund");
    expect(await questionMessages(db)).toHaveLength(2);
    const open = await listOpenQuestions(db);
    await answerQuestion(db, open[1]!.id, `${SUPER} / מכולת`);
    expect(await rows()).toEqual([["p1", null, null], ["r1", "מכולת", "owner"]]);
    expect(await loadRules(db)).toEqual([]);
  });
});
