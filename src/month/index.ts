import { posix } from "node:path";
import * as XLSX from "xlsx";
import { categorize, type Taxonomy } from "../categorize/index.js";
import type { Example } from "../categorize/prompt.js";
import { balanceOf, type Totals } from "../chat/ledger.js";
import type { Core } from "../core/index.js";
import type { Db } from "../db/client.js";
import { loadUncategorized, saveCategorized, saveCategoryQuestions } from "../db/categorize.js";
import { mergeChatInto } from "../db/questions.js";
import { importFiles, type ExportFile } from "../db/import.js";
import { loadRules } from "../db/rules.js";
import type { DedupedTransaction } from "../dedup/index.js";
import { loadEvalSet, saveEvalMonth } from "../eval/dataset.js";
import { similarHints, syncMerchantVectors } from "../db/merchant-vectors.js";
import type { Embedder } from "../providers/voyage.js";
import { clearExtraLabels } from "../db/extra-labels.js";
import type { Store } from "../store/index.js";
import { bookFor } from "../store/workbooks.js";
import { HEBREW_MONTHS, sheetNameOf, snapshotOf, type TruthRow } from "../eval/truth.js";
import { FREE, normLabel, planMonth, type Line, type Placement } from "../export/month-sheet.js";
import { editWorkbookCells, type CellEdit } from "../export/xlsx-cells.js";
import { runGate, sheetValue, type CheckResult, type Outcome } from "../gate/index.js";
import { parseExport, type ParseResult } from "../parsers/index.js";
import { saveSlotNeeds, slotChoices } from "./slots.js";

/** Where a month's run stopped (spec v5-month). Running again continues from the first stage not done. */
export type Stage = "import" | "categorize" | "questions" | "slots" | "book" | "gate" | "review" | "done";

export interface MonthDeps {
  db: Db;
  /** Uploaded exports, `<month>/<file>.xlsx` (EXPENSE_DATA_DIR/exports on the PC, the GCS bucket in the cloud). */
  exports: Store;
  /** Where the workbook and its review copies live (its folder on the PC, the OneDrive app folder in the cloud). */
  books: Store;
  /** The workbook's key in `books`. */
  workbook: string;
  taxonomy: Taxonomy;
  examples: readonly Example[];
  /** Needed only when the month has rows without a category. */
  core?: Core;
  /** Sends the questions and the approval message; without it the run says what to do instead. */
  notify?: {
    questions: (txnIds: number[]) => Promise<number>;
    /** The review copy rides along so the owner can open it on the phone. */
    approval: (month: string, text: string, review: ExportFile) => Promise<void>;
    /** Full-block questions (month_slots ids); returns how many were sent. */
    slots?: (slotIds: number[]) => Promise<number>;
  };
  log?: (line: string) => void;
  /** Close known merchants as hints for new ones (spec v10 E3a); missing when there is no VOYAGE_API_KEY. */
  embedder?: Embedder;
}

export interface MonthResult {
  stage: Stage;
  message: string;
  checks?: CheckResult[];
}

/**
 * The month a row closes in: its date, except an installment of an earlier purchase, which belongs to the month
 * before its billing date (the statement that charges it closes that month), as in the November run.
 */
export function monthOf(t: { date: string; kind: string; billingDate: string | null }): string {
  if (t.kind !== "installment" || !t.billingDate) return t.date.slice(0, 7);
  const [y, m] = t.billingDate.slice(0, 7).split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
}

export const MONTH_SQL = `CASE WHEN kind = 'installment' AND billing_date IS NOT NULL
  THEN strftime('%Y-%m', billing_date, 'start of month', '-1 month') ELSE substr(date, 1, 7) END`;

export interface MonthRow extends DedupedTransaction {
  id: number;
  category: string | null;
  subcategory: string | null;
  openQuestion: boolean;
}

export async function loadMonthRows(db: Db, month: string): Promise<MonthRow[]> {
  const r = await db.execute({
    sql: `SELECT t.*, EXISTS (SELECT 1 FROM questions q WHERE q.txn_id = t.id AND q.answer IS NULL) AS open_q
          FROM transactions t WHERE (${MONTH_SQL}) = ? ORDER BY t.date, t.id`,
    args: [month],
  });
  return r.rows.map((x) => ({
    id: Number(x["id"]), source: String(x["source"]) as MonthRow["source"], account: String(x["account"]), date: String(x["date"]),
    billingDate: x["billing_date"] === null ? null : String(x["billing_date"]), merchant: String(x["merchant"]), amount: Number(x["amount"]),
    currency: String(x["currency"]) as MonthRow["currency"], originalAmount: x["original_amount"] === null ? null : Number(x["original_amount"]),
    originalCurrency: x["original_currency"] === null ? null : (String(x["original_currency"]) as MonthRow["currency"]),
    kind: String(x["kind"]) as MonthRow["kind"], reference: x["reference"] === null ? null : String(x["reference"]),
    notes: x["notes"] === null ? null : String(x["notes"]), provisional: Number(x["provisional"]) === 1, row: Number(x["id"]),
    excluded: Number(x["excluded"]) === 1, excludedReason: (x["excluded_reason"] ?? null) as MonthRow["excludedReason"],
    duplicateGroup: x["duplicate_group"] === null ? null : String(x["duplicate_group"]), question: null,
    category: x["category"] === null ? null : String(x["category"]), subcategory: x["subcategory"] === null ? null : String(x["subcategory"]),
    openQuestion: Number(x["open_q"]) === 1,
  }));
}

export function outcomeOf(r: MonthRow): Outcome | null {
  if (r.openQuestion) return { kind: "question", question: "open" };
  if (r.excluded) return { kind: "excluded", reason: r.excludedReason ?? "excluded" };
  if (r.amount === 0) return { kind: "excluded", reason: "zero amount" };
  if (r.category) return { kind: "written", category: r.category, subcategory: r.subcategory ?? "" };
  return null;
}

/** One line per label, one formula component per row in date order (Yarin's style: =a+b+c, refunds as -x). */
export function linesOf(rows: readonly MonthRow[]): Line[] {
  const lines = new Map<string, Line>();
  for (const r of rows) {
    const o = outcomeOf(r);
    if (o?.kind !== "written") continue;
    const key = `${o.category}|${o.subcategory}`;
    const line = lines.get(key) ?? { category: o.category, subcategory: o.subcategory, amounts: [] };
    line.amounts.push(sheetValue(r, o.category));
    lines.set(key, line);
  }
  return [...lines.values()];
}

export function totalsOf(lines: readonly Line[]): Totals {
  const t: Totals = {};
  for (const l of lines) (t[l.category] ??= {})[l.subcategory] = Math.round(l.amounts.reduce((s, a) => s + a, 0) * 100) / 100;
  return t;
}

export interface ChatMergeResult { merged: number; asked: number }

/** A file row that a chat row could be: same sign, within 5 days, not already taken by another chat row. */
const CANDIDATE_SQL = `SELECT id, date, merchant, amount, kind FROM transactions t
  WHERE source <> 'chat' AND excluded = 0 AND (amount > 0) = (? > 0) AND abs(julianday(date) - julianday(?)) <= 5
    AND NOT EXISTS (SELECT 1 FROM transactions c WHERE c.source = 'chat' AND c.excluded_reason = 'merged_with:' || t.id)
  ORDER BY abs(julianday(date) - julianday(?)), id`;

const INCOME = "הכנסות";
const BIT_WORDS = /bit|ביט|paybox|פייבוקס|פיי בוקס/i;

/**
 * Chat rows against the month's bank and card files (decision 2026-12-03, "exact = merge, near = ask"):
 * one file row with the same amount within 5 days merges by itself (the file row stays and takes the chat label);
 * a near amount, or more than one exact match, becomes a "same payment?" question; no file row at all becomes a
 * "keep or remove" question (paid by the partner or from an account we do not import). Cash rows are info only and never reach here.
 */
export async function mergeChatRows(db: Db, month: string): Promise<ChatMergeResult> {
  const chat = await db.execute({
    sql: `SELECT id, date, amount, account FROM transactions t
          WHERE source = 'chat' AND excluded = 0 AND substr(date, 1, 7) = ?
            AND NOT EXISTS (SELECT 1 FROM questions q WHERE q.txn_id = t.id AND q.type = 'chat_match') ORDER BY date, id`,
    args: [month],
  });
  const result: ChatMergeResult = { merged: 0, asked: 0 };
  for (const c of chat.rows) {
    const chatId = Number(c["id"]);
    const amount = Number(c["amount"]);
    const date = String(c["date"]);
    const viaBit = c["account"] === "bit" || c["account"] === "paybox";
    const found = await db.execute({ sql: CANDIDATE_SQL, args: [amount, date, date] });
    const candidates = found.rows.filter((r) => !viaBit || r["kind"] === "bit" || BIT_WORDS.test(String(r["merchant"])));
    const exact = candidates.filter((r) => Math.abs(Number(r["amount"]) - amount) < 0.005);
    if (exact.length === 1) {
      await mergeChatInto(db, chatId, Number(exact[0]!["id"]));
      result.merged += 1;
      continue;
    }
    const slack = Math.max(20, Math.abs(amount) * 0.25);
    const near = exact.length > 1 ? exact : candidates.filter((r) => Math.abs(Number(r["amount"]) - amount) <= slack);
    const options = near.length ? [...near.slice(0, 3).map((r) => `merge:${Number(r["id"])}`), "separate"] : ["keep", "remove"];
    await db.execute({
      sql: "INSERT OR IGNORE INTO questions (txn_id, type, text, options) VALUES (?, 'chat_match', ?, ?)",
      args: [chatId, near.length ? "near" : "missing", JSON.stringify(options)],
    });
    result.asked += 1;
  }
  return result;
}

/**
 * Months the owner already filed answer a merchant before any model or question (decision 2026-12-03): the exact
 * merchant name with one label in the filled months, or the same merchant and amount when he used several labels.
 * Rows with an open category question are filed too and their question closes as answered by history.
 */
export async function fileFromHistory(db: Db, month: string, examples: readonly Example[]): Promise<number> {
  const byMerchant = new Map<string, Example[]>();
  for (const e of examples) byMerchant.set(normLabel(e.merchant), [...(byMerchant.get(normLabel(e.merchant)) ?? []), e]);
  let filed = 0;
  for (const r of await loadMonthRows(db, month)) {
    if (r.excluded || r.category || String(r.source) === "chat") continue;
    // Same direction only (decision 2026-12-06): money in takes an income label, money out an expense label. August
    // 2026's 19,000 loan from a fund otherwise took the fund's monthly-charge label as a negative expense.
    const moneyIn = r.amount < 0;
    const known = (byMerchant.get(normLabel(r.merchant)) ?? []).filter((e) => (e.category === INCOME) === moneyIn);
    // The direction is settled above; the amount match compares sizes (sheet-made examples carry income as positive).
    const hit = known.find((e) => e.amount === null) ?? known.find((e) => e.amount !== null && Math.abs(Math.abs(e.amount) - Math.abs(r.amount)) < 0.005);
    if (!hit) continue;
    await db.execute({ sql: "UPDATE transactions SET category = ?, subcategory = ?, confidence = 1, categorized_by = 'history' WHERE id = ? AND category IS NULL", args: [hit.category, hit.subcategory, r.id] });
    await db.execute({ sql: "UPDATE questions SET answer = ?, note = 'filed from past months', answered_at = datetime('now') WHERE txn_id = ? AND type = 'category' AND answer IS NULL", args: [`${hit.category} / ${hit.subcategory}`, r.id] });
    filed += 1;
  }
  return filed;
}

/** Every export in the store: `.xlsx` files whose name does not start with `_`. */
export async function listExports(exports: Store): Promise<string[]> {
  return (await exports.list()).filter((k) => posix.extname(k).toLowerCase() === ".xlsx" && !posix.basename(k).startsWith("_"));
}

async function getRun(db: Db, month: string) {
  const r = await db.execute({ sql: "SELECT stage, review_path, summary, explained, edits FROM month_runs WHERE month = ?", args: [month] });
  const x = r.rows[0];
  return x ? {
    stage: String(x["stage"]) as Stage,
    reviewPath: x["review_path"] === null ? null : String(x["review_path"]),
    explained: JSON.parse(String(x["explained"])) as string[],
    edits: x["edits"] == null ? null : (JSON.parse(String(x["edits"])) as CellEdit[]),
  } : null;
}

async function setStage(db: Db, month: string, stage: Stage, extra: { reviewPath?: string; summary?: string; edits?: CellEdit[] } = {}): Promise<void> {
  await db.execute({
    sql: `INSERT INTO month_runs (month, stage, review_path, summary, edits) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (month) DO UPDATE SET stage = excluded.stage, review_path = COALESCE(excluded.review_path, month_runs.review_path),
            summary = COALESCE(excluded.summary, month_runs.summary), edits = COALESCE(excluded.edits, month_runs.edits), updated_at = datetime('now')`,
    args: [month, stage, extra.reviewPath ?? null, extra.summary ?? null, extra.edits ? JSON.stringify(extra.edits) : null],
  });
}

export async function explainCheck(db: Db, month: string, checkId: string): Promise<void> {
  if (checkId === "open-questions") throw new Error("open questions are answered, never explained");
  const run = await getRun(db, month);
  const explained = [...new Set([...(run?.explained ?? []), checkId])];
  await db.execute({
    sql: "INSERT INTO month_runs (month, stage, explained) VALUES (?, 'gate', ?) ON CONFLICT (month) DO UPDATE SET explained = excluded.explained, updated_at = datetime('now')",
    args: [month, JSON.stringify(explained)],
  });
}

const money = (n: number) => `${n.toLocaleString("he-IL", { maximumFractionDigits: 2 })} ₪`;
export const monthName = (month: string) => `${HEBREW_MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

/** The review copy's key, next to the workbook: `<name> - <month> לבדיקה.xlsx`. */
export function reviewKeyOf(workbook: string, month: string): string {
  const ext = posix.extname(workbook);
  const dir = posix.dirname(workbook);
  const name = `${posix.basename(workbook, ext)} - ${HEBREW_MONTHS[Number(month.slice(5, 7)) - 1]} לבדיקה${ext}`;
  return dir === "." ? name : `${dir}/${name}`;
}

export function approvalText(month: string, lines: readonly Line[], placements: readonly Placement[], newMerchants: readonly string[]): string {
  const b = balanceOf(totalsOf(lines));
  // Filling an empty "רשמו ... בלחיצה" slot changes nothing of the owner's, so it is only counted; replacing a real
  // label is the one thing to check, so each one is listed (Yarin 2026-12-06: the long list hid the one rename).
  const changed = placements.filter((p) => p.how !== "existing");
  const renamed = changed.filter((p) => p.previousLabel !== null && !FREE.test(p.previousLabel));
  const filled = changed.length - renamed.length;
  return [
    `${monthName(month)}: עותק לבדיקה מוכן`,
    `הכנסות ${money(b.income)} · חסכונות ${money(b.savings)} · הוצאות ${money(b.expenses)}`,
    `מאזן ${money(b.balance)}`,
    filled ? `שורות חדשות במקומות ריקים: ${filled}` : "",
    renamed.length ? `⚠️ שורות קיימות שהוחלפו (${renamed.length}):\n${renamed.map((p) => `• ${p.category}: ${p.previousLabel} ← ${p.subcategory}`).join("\n")}` : "לא הוחלפה אף שורה קיימת.",
    newMerchants.length ? `בתי עסק חדשים: ${newMerchants.length}` : "",
    "לאשר ולהחליף את הגיליון? הקובץ המקורי נשמר בגיבוי.",
  ].filter(Boolean).join("\n");
}

/** Runs every stage it can; stops where the owner is needed. Safe to run again at any point. */
export async function runMonth(month: string, deps: MonthDeps): Promise<MonthResult> {
  const log = deps.log ?? (() => {});
  const { db } = deps;
  const run = await getRun(db, month);
  if (run?.stage === "done") return { stage: "done", message: `${monthName(month)} is already closed.` };
  // The month's year file first, so a missing one costs no import and no model call (spec v8 Y5).
  const workbook = bookFor(deps.workbook, month);
  if (!(await deps.books.exists(workbook))) return { stage: "book", message: `No workbook for ${month.slice(0, 4)} yet (${workbook}); nothing was written.` };

  // 1. Import every export; overlaps and re-imports count once.
  const files: ExportFile[] = [];
  for (const key of await listExports(deps.exports)) files.push({ name: key, bytes: await deps.exports.read(key) });
  const imported = await importFiles(db, files);
  log(`import: ${files.length} files, ${imported.inserted} new rows, ${imported.alreadyPresent} already present, ${imported.stats.overlaps} overlapping lines counted once`);
  await setStage(db, month, "import");

  // 2. Chat rows meet their bank and card rows: exact ones merge, the rest become questions.
  const chatMerge = await mergeChatRows(db, month);
  if (chatMerge.merged || chatMerge.asked) log(`chat rows: ${chatMerge.merged} merged with file rows, ${chatMerge.asked} asked`);

  // 3. Past months first, then the categorizer for what has no category yet.
  const fromHistory = await fileFromHistory(db, month, deps.examples);
  if (fromHistory) log(`filed from past months: ${fromHistory}`);
  const ids = new Set((await loadMonthRows(db, month)).filter((r) => !r.excluded).map((r) => r.id));
  const todo = (await loadUncategorized(db)).filter((r) => ids.has(r.id));
  if (todo.length) {
    if (!deps.core) return { stage: "categorize", message: `${todo.length} rows need a category and no model is configured.` };
    await setStage(db, month, "categorize");
    const before = deps.core.budget.spentUsd;
    const result = await categorize(todo, {
      core: deps.core, taxonomy: deps.taxonomy, rules: await loadRules(db), examples: deps.examples,
      save: (rows) => saveCategorized(db, rows),
      // Off unless SIMILAR_HINTS=on: they lowered Haiku's labels in the 2026-12-10 eval (spec v10 E5); kept for a Sonnet check.
      ...(deps.embedder && process.env["SIMILAR_HINTS"] === "on" && { hints: (q: Array<{ merchant: string; direction: "in" | "out" }>) => similarHints(db, deps.embedder!, q) }),
      ...(deps.log && { log: deps.log }),
    });
    await saveCategoryQuestions(db, result.questions);
    for (const id of result.ignored) await db.execute({ sql: "UPDATE transactions SET excluded = 1, excluded_reason = 'ignored_by_rule' WHERE id = ?", args: [id] });
    await setStage(db, month, "categorize", { summary: JSON.stringify({ newMerchants: result.newMerchants }) });
    log(`categorize: ${result.categorized.length} filed, ${result.questions.length} questions, ${result.ignored.length} ignored by rule, ${result.modelCalls} model calls, ${(deps.core.budget.spentUsd - before).toFixed(4)} USD`);
    if (result.pending.length) return { stage: "categorize", message: `${result.pending.length} rows failed on every model; run again to retry them.` };
  }

  // 4. Open questions stop the run.
  const rows = await loadMonthRows(db, month);
  const open = rows.filter((r) => r.openQuestion).map((r) => r.id);
  if (open.length) {
    await setStage(db, month, "questions");
    const sent = deps.notify ? await deps.notify.questions(open) : 0;
    return { stage: "questions", message: sent ? `${open.length} open questions sent to Telegram. Answer them, then run again.` : `${open.length} open questions. Answer them (npm run questions), then run again.` };
  }

  // 5. Plan the sheet and run the gate on the month's rows and the files that hold them.
  const book = Buffer.from(await deps.books.read(workbook));
  const wb = XLSX.read(book, { type: "buffer", cellFormula: true });
  const sheetName = sheetNameOf(month);
  const ws = wb.Sheets[sheetName];
  if (!ws) return { stage: "gate", message: `The workbook has no sheet ${sheetName}.` };
  const prevName = HEBREW_MONTHS[(Number(month.slice(5, 7)) + 10) % 12]!;
  const reference = month.endsWith("-01") || !wb.Sheets[prevName] ? {} : snapshotOf(wb.Sheets[prevName]!);
  const lines = linesOf(rows);
  const { edits, placements, needs } = planMonth(snapshotOf(ws), lines, reference, await slotChoices(db, month));
  if (needs.length) {
    // A full block stops the run: the owner picks the row (decision 2026-12-06), nothing is written before that.
    await setStage(db, month, "slots");
    const ids = await saveSlotNeeds(db, month, needs);
    const sent = deps.notify?.slots ? await deps.notify.slots(ids) : 0;
    const list = needs.map((n) => `  ${n.category}: no empty row for ${n.subcategory} (options: ${n.options.join(", ")})`).join("\n");
    return { stage: "slots", message: `${needs.length} full-block questions${sent ? " sent to Telegram" : ""}. Answer them, then run again.\n${list}` };
  }
  const parsed: ParseResult[] = files.map((f) => parseExport(f.bytes)).filter((p) => p.transactions.some((t) => monthOf(t) === month));
  const outcomes = new Map<DedupedTransaction, Outcome>();
  for (const r of rows) { const o = outcomeOf(r); if (o) outcomes.set(r, o); }
  const gate = runGate({ month, files: parsed, rows, outcomes, placements, explained: run?.explained ?? [] });
  if (!gate.ok) {
    await setStage(db, month, "gate");
    return { stage: "gate", message: "The completeness gate failed; nothing was written.", checks: gate.checks };
  }

  // 6. The review copy, next to the original, which stays untouched.
  const reviewPath = reviewKeyOf(workbook, month);
  const review = editWorkbookCells(book, sheetName, edits);
  await deps.books.write(reviewPath, review);
  const summary = await db.execute({ sql: "SELECT summary FROM month_runs WHERE month = ?", args: [month] });
  const newMerchants = (JSON.parse(String(summary.rows[0]?.["summary"] ?? "{}")) as { newMerchants?: string[] }).newMerchants ?? [];
  const text = approvalText(month, lines, placements, newMerchants);
  await setStage(db, month, "review", { reviewPath, edits });
  if (deps.notify) await deps.notify.approval(month, text, { name: posix.basename(reviewPath), bytes: review });
  return { stage: "review", message: `${text}\n\nreview copy: ${deps.books.where(reviewPath)}`, checks: gate.checks };
}

/**
 * An approved month's file rows with their final labels: the owner checked them, so they join the set that feeds the
 * past-months lookup, the model's examples and the eval (decision 2026-12-03; the latest 12 months, older archived).
 * Chat rows are left out: their text is the owner's, not a merchant name the files will show again.
 */
export async function truthOf(db: Db, month: string): Promise<TruthRow[]> {
  return (await loadMonthRows(db, month))
    .filter((r) => String(r.source) !== "chat" && outcomeOf(r)?.kind === "written")
    .map((r) => ({ month, date: r.date, merchant: r.merchant, amount: r.amount, kind: r.kind, source: r.source, category: r.category!, subcategory: r.subcategory ?? "" }));
}

export interface ApproveDeps {
  books: Store;
  workbook: string;
  /** Backups of the workbook before each approval (EXPENSE_DATA_DIR/backups on the PC, `backups/` beside it in the cloud). */
  backups: Store;
  /** With it, ✓ also embeds the merchants that have no vector yet (spec v10 E2); a failure only logs. */
  embedder?: Embedder;
  log?: (event: string, data: Record<string, unknown>) => void;
}

/**
 * ✓ in Telegram: back up the original, write this month's sheet into it, and add the month to the eval set in the DB.
 * Refuses unless the run is at review.
 */
export async function approveMonth(db: Db, month: string, deps: ApproveDeps, today: string): Promise<string> {
  const run = await getRun(db, month);
  // Runs reviewed before the store kept an absolute path; such a key is refused by the store and counts as missing.
  // Only that refusal counts as missing; OneDrive or disk errors go up so the reply names the real problem.
  const hasReview = run?.reviewPath
    ? await deps.books.exists(run.reviewPath).catch((e: unknown) => { if (/bad store key/.test(String(e))) return false; throw e; })
    : false;
  if (run?.stage !== "review" || !run.reviewPath || !hasReview) return `${monthName(month)}: אין עותק לבדיקה שמחכה לאישור.`;
  const workbook = bookFor(deps.workbook, month);
  const current = await deps.books.read(workbook);
  await deps.backups.write(`workbook-before-${month}-${today}.xlsx`, current);
  // Only this month's cells go into the workbook as it is now, so months approved in any order keep each other
  // (decision 2026-12-06). A run reviewed before the edits were kept falls back to the whole review copy.
  if (run.edits) await deps.books.write(workbook, editWorkbookCells(current, sheetNameOf(month), run.edits));
  else await deps.books.copy(run.reviewPath, workbook);
  await saveEvalMonth(db, month, await truthOf(db, month));
  if (deps.embedder) {
    // The whole eval set, so each merchant's label counts stay right; only merchants with no vector are embedded.
    await syncMerchantVectors(db, deps.embedder, await loadEvalSet(db))
      .then((r) => deps.log?.("vectors.sync", { month, ...r }))
      .catch((e: unknown) => deps.log?.("vectors.failed", { month, error: String(e) }));
  }
  // The month's ➕ labels are rows in the sheet now; the taxonomy reads them from there after the next restart.
  await clearExtraLabels(db, month);
  await setStage(db, month, "done");
  return `${monthName(month)} נסגר ✓ הגיליון הוחלף, הגיבוי נשמר.`;
}
