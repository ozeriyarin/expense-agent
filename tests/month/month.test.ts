import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { taxonomyFromSheets } from "../../src/categorize/taxonomy.js";
import { createCore, type Ladder, type Step } from "../../src/core/index.js";
import { openDb } from "../../src/db/client.js";
import { answerQuestion, listOpenQuestions } from "../../src/db/questions.js";
import { loadEvalSet } from "../../src/eval/dataset.js";
import { snapshotOf } from "../../src/eval/truth.js";
import { editWorkbookCells } from "../../src/export/xlsx-cells.js";
import { approvalText, approveMonth, explainCheck, fileFromHistory, mergeChatRows, monthOf, runMonth, type MonthDeps } from "../../src/month/index.js";
import { rowsToXlsx } from "../../src/parsers/index.js";
import { LocalStore } from "../../src/store/index.js";
import { BrainProvider } from "../fixtures/brain-provider.js";
import { isracardRows } from "../fixtures/synthetic-exports.js";

// Synthetic only: invented merchants, amounts and labels.
const FUN = "פנאי ובילויים";
const SUPER = "סופר, מזון ופארם";
const CAR = "רכב ותחבורה";

function workbook(): Buffer {
  const ws: XLSX.WorkSheet = { "!ref": "A1:Z50" };
  const put = (ref: string, v: string | number) => { ws[ref] = typeof v === "number" ? { t: "n", v } : { t: "s", v }; };
  put("L33", "קניות בסופר"); put("P33", "בתי קפה"); put("T15", "חניונים"); put("T16", "רשמו הוצאה בלחיצה");
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["x"]]), "ספטמבר");
  XLSX.utils.book_append_sheet(wb, ws, "אוקטובר");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "month-"));
  mkdirSync(join(dir, "exports", "any-folder"), { recursive: true });
  writeFileSync(join(dir, "exports", "any-folder", "card.xlsx"), rowsToXlsx(isracardRows()));
  const workbookPath = join(dir, "book 2026.xlsx");
  writeFileSync(workbookPath, workbook());
  // Labels the owner used: one value each so the taxonomy reader counts them.
  const taxonomy = taxonomyFromSheets([{ L33: { label: "קניות בסופר" }, N33: { value: 1 }, P33: { label: "בתי קפה" }, R33: { value: 1 }, T15: { label: "חניונים" }, V15: { value: 1 }, T16: { label: "סטרימינג" }, V16: { value: 1 } }]);
  const brain = new BrainProvider({
    "fake-cheap": (m) => (m.includes("חניון") ? { category: CAR, subcategory: "חניונים", confidence: 0.95 }
      : m.includes("סופר") ? { category: SUPER, subcategory: "קניות בסופר", confidence: 0.95 }
      : m.includes("STREAM") ? { category: CAR, subcategory: "סטרימינג", confidence: 0.4 } // unsure -> a question
      : { category: FUN, subcategory: "בתי קפה", confidence: 0.9 }),
  });
  const rung = { provider: "fake" as const, model: "fake-cheap", maxRetries: 0, timeoutMs: 1000, backoffMs: 1 };
  const ladders = Object.fromEntries(["guard", "categorize", "escalate", "ask", "report", "chat"].map((s) => [s, [rung]])) as Record<Step, Ladder>;
  const db = await openDb(":memory:");
  const sent = { questions: [] as number[][], approvals: [] as string[], files: [] as string[] };
  const books = new LocalStore(dir);
  const deps: MonthDeps = {
    db, exports: new LocalStore(join(dir, "exports")), books, workbook: "book 2026.xlsx", taxonomy, examples: [],
    core: createCore({ providers: { fake: brain }, budget: { softUsd: 2, hardUsd: 3 }, ladders }),
    notify: {
      questions: async (ids) => { sent.questions.push(ids); return ids.length; },
      approval: async (_m, text, review) => { sent.approvals.push(text); sent.files.push(review.name); },
    },
  };
  const approve = { books, workbook: "book 2026.xlsx", backups: new LocalStore(join(dir, "backups")) };
  return { dir, db, deps, sent, workbookPath, approve };
}

describe("monthly flow (spec v5-month)", () => {
  it("stops for questions, then the gate, then writes a review copy and replaces the workbook only on approval", async () => {
    const { dir, db, deps, sent, workbookPath, approve } = await setup();
    const original = readFileSync(workbookPath);

    const first = await runMonth("2026-10", deps);
    expect(first.stage).toBe("questions");
    expect(sent.questions[0]).toHaveLength(1);

    const [q] = await listOpenQuestions(db);
    await answerQuestion(db, q!.id, q!.options[0]!); // the guess: רכב ותחבורה / סטרימינג

    const second = await runMonth("2026-10", deps);
    expect(second.stage).toBe("gate"); // the synthetic statement prints a total its rows do not reach
    const failed = second.checks!.filter((c) => c.status === "fail").map((c) => c.id);
    expect(failed).toContain("statement:isracard:5678");
    expect(readFileSync(workbookPath).equals(original)).toBe(true);

    for (const id of failed) await explainCheck(db, "2026-10", id);
    const third = await runMonth("2026-10", deps);
    expect(third.stage).toBe("review");
    expect(sent.approvals[0]).toMatch(/אוקטובר 2026: עותק לבדיקה מוכן/);
    expect(sent.files).toEqual(["book 2026 - אוקטובר לבדיקה.xlsx"]); // the copy goes to the phone with the message
    const review = join(dir, "book 2026 - אוקטובר לבדיקה.xlsx");
    expect(existsSync(review)).toBe(true);
    expect(readFileSync(workbookPath).equals(original)).toBe(true); // still untouched

    const sheet = snapshotOf(XLSX.read(readFileSync(review), { type: "buffer", cellFormula: true }).Sheets["אוקטובר"]!);
    expect(sheet["V15"]?.value).toBe(41); // the parking row lands on its existing label

    // Another month is approved first: ✓ on October writes only October's cells and keeps September's.
    writeFileSync(workbookPath, editWorkbookCells(readFileSync(workbookPath), "ספטמבר", [{ ref: "A1", kind: "formula", formula: "77", cached: 77 }]));
    const beforeApproval = readFileSync(workbookPath);
    await db.execute("INSERT INTO extra_labels (category, label, month, created_by) VALUES ('x', 'a', '2026-10', 't'), ('x', 'b', '2026-11', 't')");
    const embedded: string[] = [];
    const embedder = { model: "fake", embed: async (t: readonly string[]) => { embedded.push(...t); return t.map(() => new Array<number>(1024).fill(0.5)); } };
    expect(await approveMonth(db, "2026-10", { ...approve, embedder }, "2026-11-01")).toMatch(/נסגר/);
    // ✓ embeds the month's merchants (spec v10 E2).
    expect(Number((await db.execute("SELECT COUNT(*) AS n FROM merchant_vectors")).rows[0]!["n"])).toBe(embedded.length);
    expect(embedded.length).toBeGreaterThan(0);
    // ✓ clears that month's ➕ labels only: the sheet holds them now.
    expect((await db.execute("SELECT month FROM extra_labels")).rows.map((r) => r["month"])).toEqual(["2026-11"]);
    const approved = XLSX.read(readFileSync(workbookPath), { type: "buffer", cellFormula: true });
    expect(snapshotOf(approved.Sheets["ספטמבר"]!)["A1"]?.value).toBe(77);
    expect(snapshotOf(approved.Sheets["אוקטובר"]!)).toEqual(snapshotOf(XLSX.read(readFileSync(review), { type: "buffer", cellFormula: true }).Sheets["אוקטובר"]!));
    expect(readFileSync(join(dir, "backups", "workbook-before-2026-10-2026-11-01.xlsx")).equals(beforeApproval)).toBe(true);

    // The approved month joins the set the next run reads: past-months lookup, model examples and eval.
    const truth = await loadEvalSet(db);
    expect(truth.length).toBeGreaterThan(0);
    expect(truth.every((t) => t.month === "2026-10" && t.source !== "chat" && t.category !== "")).toBe(true);
    expect(truth).toContainEqual(expect.objectContaining({ category: CAR, subcategory: "סטרימינג" })); // the owner's answer
    expect((await runMonth("2026-10", deps)).stage).toBe("done");
    expect(await approveMonth(db, "2026-10", approve, "2026-11-01")).toMatch(/אין עותק/);
  });

  it("writes into the month's year file whatever year the configured name has, and stops when that file is missing (spec v8 Y1)", async () => {
    const { db, deps, workbookPath } = await setup();
    const original = readFileSync(workbookPath);
    const missing = await runMonth("2026-10", { ...deps, workbook: "other 2026.xlsx" });
    expect(missing).toMatchObject({ stage: "book", message: expect.stringContaining("other 2026.xlsx") });
    expect((await db.execute("SELECT COUNT(*) AS n FROM transactions")).rows[0]!["n"]).toBe(0); // checked before the import
    await runMonth("2026-10", deps);
    const [q] = await listOpenQuestions(db);
    await answerQuestion(db, q!.id, q!.options[0]!);
    // A name of another year still finds "book 2026.xlsx" for a 2026 month.
    expect((await runMonth("2026-10", { ...deps, workbook: "book 2031.xlsx" })).stage).toBe("gate");
    expect(readFileSync(workbookPath).equals(original)).toBe(true);
  });

  it("the approval message counts filled empty slots and lists only replaced labels", () => {
    const lines = [{ category: FUN, subcategory: "בתי קפה", amounts: [10] }];
    const at = (subcategory: string, previousLabel: string | null, how: "free_slot" | "renamed_unused" | "existing") => ({ category: FUN, subcategory, row: 33, how, previousLabel, total: 10 });
    const text = approvalText("2026-06", lines, [at("פרחים", "רשמו הוצאה בלחיצה", "free_slot"), at("מתנות", null, "free_slot"), at("משיכת כסף", "לימודים וקורסים", "renamed_unused"), at("בתי קפה", "בתי קפה", "existing")], []);
    expect(text).toContain("שורות חדשות במקומות ריקים: 2");
    expect(text).toContain(`• ${FUN}: לימודים וקורסים ← משיכת כסף`);
    expect(text).not.toContain("פרחים");
    expect(approvalText("2026-06", lines, [at("פרחים", "רשמו הוצאה בלחיצה", "free_slot")], [])).toContain("לא הוחלפה אף שורה קיימת.");
  });

  it("an installment belongs to the month before its billing date", () => {
    expect(monthOf({ date: "2026-03-26", kind: "installment", billingDate: "2026-06-10" })).toBe("2026-05");
    expect(monthOf({ date: "2026-03-26", kind: "purchase", billingDate: "2026-06-10" })).toBe("2026-03");
    expect(monthOf({ date: "2025-12-20", kind: "installment", billingDate: "2026-01-10" })).toBe("2025-12");
  });

  it("past months file an exact merchant before the model, and close its open question", async () => {
    const db = await openDb(":memory:");
    const ins = async (hash: string, merchant: string, amount: number) => Number((await db.execute({
      sql: "INSERT INTO transactions (txn_hash, source, account, date, merchant, amount, currency, kind) VALUES (?, 'isracard', 'x', '2026-06-10', ?, ?, 'ILS', 'purchase')",
      args: [hash, merchant, amount],
    })).lastInsertRowid);
    const known = await ins("h1", "מכולת בדיונית", 30);
    await ins("h2", "מכולת בדיונית סניף 2", 30); // not the exact name: left for the model
    await ins("h3", "חנות רב תחומית", 99); // several labels in the past, this amount matches one
    await ins("h4", "חנות רב תחומית", 12); // several labels, amount unknown: left for the model
    await db.execute({ sql: "INSERT INTO questions (txn_id, type, text, options) VALUES (?, 'category', 'Unsure', '[\"other\"]')", args: [known] });
    const examples = [
      { merchant: "מכולת בדיונית", amount: null, category: SUPER, subcategory: "מכולת" },
      { merchant: "חנות רב תחומית", amount: 99, category: FUN, subcategory: "בתי קפה" },
      { merchant: "חנות רב תחומית", amount: 50, category: SUPER, subcategory: "מכולת" },
    ];
    expect(await fileFromHistory(db, "2026-06", examples)).toBe(2);
    const rows = await db.execute("SELECT txn_hash, subcategory, categorized_by FROM transactions ORDER BY id");
    expect(rows.rows.map((r) => [r["txn_hash"], r["subcategory"], r["categorized_by"]])).toEqual([
      ["h1", "מכולת", "history"], ["h2", null, null], ["h3", "בתי קפה", "history"], ["h4", null, null],
    ]);
    expect(await listOpenQuestions(db)).toEqual([]);
  });

  it("past months never give money in an expense label, or money out an income label", async () => {
    const db = await openDb(":memory:");
    const ins = async (hash: string, amount: number) => db.execute({
      sql: "INSERT INTO transactions (txn_hash, source, account, date, merchant, amount, currency, kind) VALUES (?, 'hapoalim_account', 'account', '2026-06-10', 'קרן בדיונית', ?, 'ILS', 'transfer')",
      args: [hash, amount],
    });
    await ins("loan", -9000); // a loan paid out by the fund: money in
    await ins("fee", 40); // the fund's monthly charge: money out
    const examples = [{ merchant: "קרן בדיונית", amount: null, category: "מימון ובנקים", subcategory: "קרן בדיונית" }];
    expect(await fileFromHistory(db, "2026-06", examples)).toBe(1);
    const rows = await db.execute("SELECT txn_hash, subcategory FROM transactions ORDER BY id");
    expect(rows.rows.map((r) => [r["txn_hash"], r["subcategory"]])).toEqual([["loan", null], ["fee", "קרן בדיונית"]]);
  });

  describe("chat rows against the files (exact = merge, near = ask)", () => {
    const setupMerge = async () => {
      const db = await openDb(":memory:");
      const ins = async (hash: string, source: string, account: string, date: string, merchant: string, amount: number, kind: string, category: string | null, excluded = 0) => {
        const r = await db.execute({
          sql: "INSERT INTO transactions (txn_hash, source, account, date, merchant, amount, currency, kind, category, subcategory, categorized_by, excluded, excluded_reason) VALUES (?, ?, ?, ?, ?, ?, 'ILS', ?, ?, ?, ?, ?, ?)",
          args: [hash, source, account, date, merchant, amount, kind, category, category ? "בתי קפה" : null, source === "chat" ? "chat:owner" : null, excluded, excluded ? "cash_info_only" : null],
        });
        return Number(r.lastInsertRowid);
      };
      const rows = async () => (await db.execute("SELECT txn_hash, excluded, excluded_reason, category FROM transactions ORDER BY id")).rows.map((r) => [r["txn_hash"], r["excluded"], r["excluded_reason"], r["category"]]);
      return { db, ins, rows };
    };

    it("one exact bank Bit row merges; the file row stays and takes the label", async () => {
      const { db, ins, rows } = await setupMerge();
      await ins("c1", "chat", "bit", "2026-10-03", "ביט לחבר", 80, "bit", FUN);
      const b1 = await ins("b1", "hapoalim_account", "x", "2026-10-05", "ביט", 80, "bit", null);
      await ins("b2", "hapoalim_account", "x", "2026-10-30", "ביט", 80, "bit", null); // too far: stays for the categorizer
      expect(await mergeChatRows(db, "2026-10")).toEqual({ merged: 1, asked: 0 });
      expect(await rows()).toEqual([["c1", 1, `merged_with:${b1}`, FUN], ["b1", 0, null, FUN], ["b2", 0, null, null]]);
      expect(await mergeChatRows(db, "2026-10")).toEqual({ merged: 0, asked: 0 }); // runs again safely
    });

    it("a card purchase merges too, and an owner label on the file row wins", async () => {
      const { db, ins, rows } = await setupMerge();
      await ins("c1", "chat", "other", "2026-10-10", "המבורגר", 61, "purchase", FUN);
      const k1 = await ins("k1", "isracard", "x", "2026-10-11", "בורגר בע\"מ", 61, "purchase", SUPER);
      await db.execute({ sql: "UPDATE transactions SET categorized_by = 'owner' WHERE id = ?", args: [k1] });
      expect(await mergeChatRows(db, "2026-10")).toEqual({ merged: 1, asked: 0 });
      expect(await rows()).toEqual([["c1", 1, `merged_with:${k1}`, FUN], ["k1", 0, null, SUPER]]);
    });

    it("a near amount becomes a question; yes merges, no keeps both", async () => {
      const { db, ins, rows } = await setupMerge();
      await ins("c1", "chat", "other", "2026-10-10", "המבורגר", 61, "purchase", FUN);
      const k1 = await ins("k1", "isracard", "x", "2026-10-11", "בורגר", 66, "purchase", null);
      await ins("c2", "chat", "other", "2026-10-20", "פיצה", 50, "purchase", FUN);
      await ins("k2", "isracard", "x", "2026-10-20", "פיצה", 55, "purchase", null);
      expect(await mergeChatRows(db, "2026-10")).toEqual({ merged: 0, asked: 2 });
      const [q1, q2] = await listOpenQuestions(db);
      expect(q1).toMatchObject({ type: "chat_match", text: "near", options: [`merge:${k1}`, "separate"] });
      await answerQuestion(db, q1!.id, `merge:${k1}`);
      await answerQuestion(db, q2!.id, "separate");
      expect(await rows()).toEqual([["c1", 1, `merged_with:${k1}`, FUN], ["k1", 0, null, FUN], ["c2", 0, null, FUN], ["k2", 0, null, null]]);
      expect(await mergeChatRows(db, "2026-10")).toEqual({ merged: 0, asked: 0 }); // answered rows are not asked again
    });

    it("two exact matches ask instead of guessing", async () => {
      const { db, ins } = await setupMerge();
      await ins("c1", "chat", "other", "2026-10-10", "קפה", 18, "purchase", FUN);
      const k1 = await ins("k1", "isracard", "x", "2026-10-10", "קפה א", 18, "purchase", null);
      const k2 = await ins("k2", "isracard", "x", "2026-10-11", "קפה ב", 18, "purchase", null);
      expect(await mergeChatRows(db, "2026-10")).toEqual({ merged: 0, asked: 1 });
      expect((await listOpenQuestions(db))[0]!.options).toEqual([`merge:${k1}`, `merge:${k2}`, "separate"]);
    });

    it("no file row asks keep or remove; cash rows are never matched", async () => {
      const { db, ins, rows } = await setupMerge();
      await ins("c1", "chat", "bit", "2026-10-10", "ביט לחבר", 100, "bit", FUN);
      await ins("k1", "isracard", "x", "2026-10-10", "חנות", 100, "purchase", null); // not a Bit row: a Bit payment cannot be it
      await ins("c2", "chat", "cash", "2026-10-12", "קפה", 18, "purchase", FUN, 1);
      expect(await mergeChatRows(db, "2026-10")).toEqual({ merged: 0, asked: 1 });
      const [q] = await listOpenQuestions(db);
      expect(q).toMatchObject({ text: "missing", options: ["keep", "remove"] });
      await answerQuestion(db, q!.id, "remove");
      expect((await rows())[0]).toEqual(["c1", 1, "removed_at_month_end", FUN]);
    });
  });
});
