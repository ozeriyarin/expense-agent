import * as XLSX from "xlsx";
import { aliasLabel, type Aliases } from "../categorize/taxonomy.js";
import { matchRule } from "../categorize/rules.js";
import type { Db } from "../db/client.js";
import { loadRules } from "../db/rules.js";
import { saveEvalMonth } from "../eval/dataset.js";
import { estimateEval, type Estimate } from "../eval/run.js";
import { LADDERS } from "../core/ladders.js";
import { matchTruth, sheetLines, sheetNameOf, type SheetLine, type TruthReport } from "../eval/truth.js";
import { bookFor } from "../store/workbooks.js";
import { fileMonth, linesOf, loadMonthRows, monthName, totalsOf, type MonthDeps, type MonthRow, type MonthResult } from "./index.js";

/** Labels for rows the owner's sheet names unambiguously (spec v13 L1); rows already labelled keep theirs. */
export function sheetLabels(month: string, rows: readonly MonthRow[], lines: readonly SheetLine[]): TruthReport<MonthRow> & { labels: Array<{ id: number; category: string; subcategory: string }> } {
  const eligible = rows.filter((r) => !r.excluded && r.amount !== 0 && String(r.source) !== "chat");
  const report = matchTruth(month, eligible, lines);
  const labels = report.matched.filter((m) => m.row.category === null && !m.row.openQuestion).map((m) => ({ id: m.row.id, category: m.category, subcategory: m.subcategory }));
  return { ...report, labels };
}

export async function saveSheetLabels(db: Db, labels: ReadonlyArray<{ id: number; category: string; subcategory: string }>): Promise<void> {
  if (!labels.length) return;
  await db.batch(
    labels.map((l) => ({
      sql: "UPDATE transactions SET category = ?, subcategory = ?, confidence = 1, categorized_by = 'sheet' WHERE id = ? AND category IS NULL",
      args: [l.category, l.subcategory, l.id],
    })),
    "write",
  );
}

export interface SheetDiff { category: string; subcategory: string; sheet: number; db: number }

/** Each sheet line's value vs the DB rows labelled to it, and DB labels the sheet lacks (spec v13 L3); only differences. */
export function sheetCheck(rows: readonly MonthRow[], lines: readonly SheetLine[]): SheetDiff[] {
  const round = (n: number) => Math.round(n * 100) / 100;
  const sheet = new Map<string, number>();
  for (const l of lines) sheet.set(`${l.category}|${l.subcategory}`, (sheet.get(`${l.category}|${l.subcategory}`) ?? 0) + l.components.reduce((s, c) => s + c, 0));
  const dbTotals = new Map<string, number>();
  for (const [category, labels] of Object.entries(totalsOf(linesOf(rows)))) for (const [sub, v] of Object.entries(labels)) dbTotals.set(`${category}|${sub}`, v);
  const diffs: SheetDiff[] = [];
  for (const key of new Set([...sheet.keys(), ...dbTotals.keys()])) {
    const [category = "", subcategory = ""] = key.split("|");
    const s = round(sheet.get(key) ?? 0);
    const d = round(dbTotals.get(key) ?? 0);
    if (Math.abs(s - d) >= 0.005) diffs.push({ category, subcategory, sheet: s, db: d });
  }
  return diffs.sort((a, b) => a.category.localeCompare(b.category) || a.subcategory.localeCompare(b.subcategory));
}

export interface LabelDeps extends MonthDeps {
  aliases: Aliases;
  /** YYYY-MM-DD; only months before this one can be labelled from their sheet. */
  today: string;
}

export interface LabelResult extends MonthResult {
  matched: number;
  diffs: SheetDiff[];
}

/** The owner's sheet runs to the 10th of the next month, so a month is over on the 11th. */
export function monthOver(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01-11` : `${y}-${String(m + 1).padStart(2, "0")}-11`;
}

interface Prepared { lines: SheetLine[]; unreadable: number; rows: MonthRow[]; report: ReturnType<typeof sheetLabels> }

/** Refuses a month that is not over, already closed, in a month run, without rows, or with an empty sheet. */
async function prepare(month: string, deps: LabelDeps): Promise<Prepared | MonthResult> {
  if (deps.today < monthOver(month)) return { stage: "book", message: `${month} is not over; only finished months the owner filled by hand are labelled from the sheet.` };
  const run = await deps.db.execute({ sql: "SELECT stage FROM month_runs WHERE month = ?", args: [month] });
  const stage = run.rows[0] ? String(run.rows[0]["stage"]) : null;
  if (stage === "done") return { stage: "done", message: `${monthName(month)} is already closed.` };
  if (stage && !["categorize", "questions"].includes(stage)) return { stage: stage as MonthResult["stage"], message: `${month} is in a month run (stage ${stage}); finish it with npm run month.` };
  const workbook = bookFor(deps.workbook, month);
  if (!(await deps.books.exists(workbook))) return { stage: "book", message: `No workbook for ${month.slice(0, 4)} (${workbook}).` };
  const ws = XLSX.read(Buffer.from(await deps.books.read(workbook)), { type: "buffer", cellFormula: true }).Sheets[sheetNameOf(month)];
  if (!ws) return { stage: "book", message: `The workbook has no sheet ${sheetNameOf(month)}.` };
  const read = sheetLines(ws);
  const lines = read.lines.map((l) => ({ ...l, subcategory: aliasLabel(deps.aliases, l.category, l.subcategory) }));
  if (!lines.length) return { stage: "book", message: `The ${sheetNameOf(month)} sheet has no filled lines; this month needs npm run month, not labels.` };
  const rows = await loadMonthRows(deps.db, month);
  if (!rows.length) return { stage: "import", message: `No rows for ${month}; import its exports first (npm run import).` };
  return { lines, unreadable: read.unreadable, rows, report: sheetLabels(month, rows, lines) };
}

const isResult = (p: Prepared | MonthResult): p is MonthResult => "stage" in p;

export interface LabelEstimate { matched: number; ruleCovered: number; leftovers: number; estimate: Estimate }

/** What a label run would do and cost, with no write and no call (spec v13 L5); past-months lookup not counted. */
export async function estimateLabel(month: string, deps: LabelDeps): Promise<LabelEstimate | MonthResult> {
  const p = await prepare(month, deps);
  if (isResult(p)) return p;
  const labelled = new Set(p.report.labels.map((l) => l.id));
  const left = p.rows.filter((r) => !r.excluded && r.amount !== 0 && r.category === null && !r.openQuestion && !labelled.has(r.id));
  const rules = await loadRules(deps.db);
  const forModel = left.filter((r) => !matchRule(rules, { merchant: r.merchant, amount: r.amount, txnHash: "" }));
  const firstRungs = { ...LADDERS, categorize: LADDERS.categorize.slice(0, 1), escalate: LADDERS.escalate.slice(0, 1) };
  const asTruth = forModel.map((r) => ({ month, date: r.date, merchant: r.merchant, amount: r.amount, kind: r.kind, source: r.source, category: "", subcategory: "" }));
  return { matched: p.report.labels.length, ruleCovered: left.length - forModel.length, leftovers: forModel.length, estimate: estimateEval(asTruth, deps.taxonomy, deps.examples, firstRungs, ["categorize", "escalate"]) };
}

/** Labels a hand-filled month: sheet first, then the month steps up to questions; closes it when nothing differs (spec v13). */
export async function labelMonth(month: string, deps: LabelDeps, close = false): Promise<LabelResult> {
  const log = deps.log ?? (() => {});
  const p = await prepare(month, deps);
  if (isResult(p)) return { ...p, matched: 0, diffs: [] };
  const { report } = p;
  await saveSheetLabels(deps.db, report.labels);
  if (report.truth.length) await saveEvalMonth(deps.db, month, report.truth);
  log(`sheet: ${report.labels.length} rows labelled, ${report.components} amounts (${report.ambiguous} ambiguous, ${report.unmatched} with no row), ${p.unreadable} unreadable formulas`);
  const stopped = await fileMonth(month, deps);
  if (stopped) return { ...stopped, matched: report.labels.length, diffs: [] };
  const diffs = sheetCheck(await loadMonthRows(deps.db, month), p.lines);
  if (diffs.length && !close) {
    return { stage: "questions", matched: report.labels.length, diffs, message: `${diffs.length} sheet lines differ from the labelled rows; nothing changed. Review them, then run again with --close.` };
  }
  await deps.db.execute({
    sql: `INSERT INTO month_runs (month, stage, summary) VALUES (?, 'done', ?)
          ON CONFLICT (month) DO UPDATE SET stage = 'done', summary = excluded.summary, updated_at = datetime('now')`,
    args: [month, JSON.stringify({ labelledFromSheet: true, diffs: diffs.length })],
  });
  return { stage: "done", matched: report.labels.length, diffs, message: `${monthName(month)} labelled from the sheet and closed.` };
}
