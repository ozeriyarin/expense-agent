import type { DedupedTransaction } from "../dedup/index.js";
import type { Placement } from "../export/month-sheet.js";
import type { ParseResult, Transaction } from "../parsers/types.js";

/**
 * Completeness gate (decision 2026-12-03): nothing is written to the workbook until every check passes or its
 * failure is marked explained by the owner. Pure code, no model calls. Details name source, account and row numbers;
 * they are shown to the owner and never logged.
 */

/** What happened to one parsed row of the month. Every in-month row needs exactly one. */
export type Outcome =
  | { kind: "written"; category: string; subcategory: string }
  | { kind: "excluded"; reason: string }
  | { kind: "question"; question: string };

export type CheckStatus = "pass" | "fail" | "explained" | "not_available";

export interface CheckResult {
  /** Stable id; the owner marks a legitimate difference explained by this id. */
  id: string;
  title: string;
  status: CheckStatus;
  details: string[];
}

export interface GateInput {
  /** yyyy-mm */
  month: string;
  /** Every export of the run, as parsed (before dedup). */
  files: ParseResult[];
  /** Every row after dedup, any month. */
  rows: DedupedTransaction[];
  /** Outcome per row, keyed by the row object itself. */
  outcomes: Map<DedupedTransaction, Outcome>;
  /** Placements returned by planMonth for this month's lines. */
  placements: Placement[];
  /** Ids of failed checks the owner accepted. */
  explained?: string[];
}

export interface GateResult {
  ok: boolean;
  checks: CheckResult[];
}

const INCOME = "הכנסות";
const QUESTIONS = "open-questions";
const CENT = 0.005;
const round = (n: number) => Math.round(n * 100) / 100;
const where = (t: Transaction) => `${t.source} ${t.account} row ${t.row}`;

/** Value the row contributes to the sheet: income credits are negative in the data and positive in the sheet. */
export function sheetValue(t: Transaction, category: string): number {
  return category === INCOME ? -t.amount : t.amount;
}

function outcomesCheck(input: GateInput): CheckResult {
  const details: string[] = [];
  for (const row of input.rows) {
    const outcome = input.outcomes.get(row);
    const inMonth = row.date.startsWith(input.month);
    if (inMonth && !outcome) details.push(`${where(row)}: no outcome (not written, not excluded, not asked)`);
    // An installment of an earlier purchase belongs to the month it is charged in (decision 2026-12-01).
    if (!inMonth && outcome?.kind === "written" && row.kind !== "installment")
      details.push(`${where(row)}: written but dated ${row.date}, outside ${input.month}`);
  }
  return { id: "outcomes", title: "Every row of the month has exactly one outcome", status: details.length ? "fail" : "pass", details };
}

/** Separate from the outcomes check because it can never be marked explained: the export never runs with open questions. */
function questionsCheck(input: GateInput): CheckResult {
  const details = [...input.outcomes].filter(([, o]) => o.kind === "question").map(([row]) => `${where(row)}: open question`);
  return { id: QUESTIONS, title: "No open questions", status: details.length ? "fail" : "pass", details };
}

/** The main statement of a card export is its most common billing date; other dates are off-cycle charges. */
function mainBillingDate(transactions: Transaction[]): string | null {
  const counts = new Map<string, number>();
  for (const t of transactions) if (t.billingDate) counts.set(t.billingDate, (counts.get(t.billingDate) ?? 0) + 1);
  // On a tie the later date wins: off-cycle charges are billed before the statement date.
  return [...counts].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0]?.[0] ?? null;
}

function statementChecks(files: ParseResult[]): CheckResult[] {
  return files
    .filter((f) => f.source !== "hapoalim_account")
    .map((f) => {
      const id = `statement:${f.source}:${f.account}`;
      const title = `${f.source} ${f.account}: rows add up to the statement total`;
      if (f.statementTotal === null) return { id, title, status: "not_available", details: ["this export prints no total"] };
      // The bank card's "previous charges" total covers every row of the file, off-cycle ones included (July 2026: a
      // tax-free refund billed on the 10th sits inside the 2 August total); the other exports total one billing date.
      const billing = f.source === "hapoalim_card" ? null : mainBillingDate(f.transactions);
      const rows = f.transactions.filter((t) => t.currency === "ILS" && (billing === null || t.billingDate === billing));
      const sum = round(rows.reduce((s, t) => s + t.amount, 0));
      const diff = round(sum - f.statementTotal);
      const details = Math.abs(diff) > CENT ? [`rows${billing ? ` billed ${billing}` : " in the file"} sum to ${sum}, statement says ${f.statementTotal} (difference ${diff})`] : [];
      return { id, title, status: details.length ? "fail" : "pass", details };
    });
}

/** Each printed balance must follow from the one before it; a missing or extra movement breaks the chain. */
function balanceChecks(files: ParseResult[]): CheckResult[] {
  return files
    .filter((f) => f.source === "hapoalim_account")
    .map((f) => {
      const id = `balance:${f.account}`;
      const title = "Bank account: every balance follows from the movement before it";
      const ts = f.transactions;
      if (ts.length < 2 || ts.some((t) => t.balance == null)) return { id, title, status: "not_available", details: ["no balance column"] };
      // Exports list movements newest first or oldest first; `newer` is the later one of each adjacent pair.
      const newestFirst = ts[0]!.date >= ts.at(-1)!.date;
      const details: string[] = [];
      for (let i = 1; i < ts.length; i++) {
        const [newer, older] = newestFirst ? [ts[i - 1]!, ts[i]!] : [ts[i]!, ts[i - 1]!];
        const expected = round(older.balance! - newer.amount);
        if (Math.abs(expected - newer.balance!) > CENT) details.push(`between rows ${older.row} and ${newer.row}: expected ${expected}, printed ${newer.balance}`);
      }
      return { id, title, status: details.length ? "fail" : "pass", details };
    });
}

function sheetTotalCheck(input: GateInput): CheckResult {
  let written = 0;
  for (const [row, outcome] of input.outcomes) if (outcome.kind === "written") written += sheetValue(row, outcome.category);
  written = round(written);
  const placed = round(input.placements.reduce((s, p) => s + p.total, 0));
  const details = Math.abs(written - placed) > CENT ? [`written rows sum to ${written}, the sheet cells to ${placed}`] : [];
  return { id: "sheet-total", title: "Sheet cells add up to the rows written", status: details.length ? "fail" : "pass", details };
}

function warningsCheck(files: ParseResult[]): CheckResult {
  const details = files.flatMap((f) => f.warnings.map((w) => `${f.source} ${f.account}: ${w}`));
  return { id: "parser-warnings", title: "No row was skipped while parsing", status: details.length ? "fail" : "pass", details };
}

export function runGate(input: GateInput): GateResult {
  const explained = new Set(input.explained ?? []);
  const checks = [
    outcomesCheck(input),
    questionsCheck(input),
    ...statementChecks(input.files),
    ...balanceChecks(input.files),
    sheetTotalCheck(input),
    warningsCheck(input.files),
  ].map((c) => (c.status === "fail" && c.id !== QUESTIONS && explained.has(c.id) ? { ...c, status: "explained" as const } : c));
  return { ok: checks.every((c) => c.status !== "fail"), checks };
}
