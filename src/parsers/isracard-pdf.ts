import type { ParseResult, Transaction, TxnKind } from "./types.js";

/** One positioned text run of a PDF page (x is its left edge, y its baseline, both in PDF space). */
export interface PdfItem {
  str: string;
  x: number;
  y: number;
  width: number;
  page: number;
}

type Table = "domestic" | "abroad";
interface Column { name: string; right: number }

const DATE = /^(\d{2})\/(\d{2})\/(\d{2})$/;
const NUMBER = /^-?[\d,]+\.\d{2}-?$/;
const CURRENCY: Record<string, string> = { "₪": "ILS", $: "USD", "€": "EUR" };
const SLACK = 3;

const isoOf = (s: string): string | null => {
  const m = DATE.exec(s.trim());
  return m ? `20${m[3]}-${m[2]}-${m[1]}` : null;
};
const numberOf = (s: string): number | null => {
  const t = s.trim();
  if (!NUMBER.test(t)) return null;
  const v = Number(t.replace(/[,-]/g, ""));
  return t.includes("-") ? -v : v;
};
const right = (i: PdfItem) => i.x + i.width;

/** Text rows of the whole document, top to bottom, each row's items right to left (Hebrew reading order). */
export function pdfRows(items: readonly PdfItem[]): PdfItem[][] {
  const rows = new Map<string, PdfItem[]>();
  for (const it of items) {
    if (!it.str.trim()) continue;
    const key = `${it.page}:${Math.round(it.y)}`;
    rows.set(key, [...(rows.get(key) ?? []), it]);
  }
  return [...rows.values()]
    .sort((a, b) => a[0]!.page - b[0]!.page || Math.round(b[0]!.y) - Math.round(a[0]!.y))
    .map((r) => r.sort((a, b) => right(b) - right(a)));
}

/** Column right edges from a table's first header line; "סכום" repeats, so it is numbered from the right. */
function headerColumns(row: PdfItem[]): { table: Table; columns: Column[] } | null {
  const words = row.map((i) => i.str.trim());
  if (!words.includes("תאריך") || !words.includes("שם")) return null;
  const table: Table | null = words.includes("ענף") ? "domestic" : words.includes("מקורי") ? "abroad" : null;
  if (!table) return null;
  const sums = table === "domestic" ? ["amount", "charge"] : ["original", "usd", "amount", "charge"];
  const dates = ["date", "conversion"];
  const named: Record<string, string> = { כרטיס: "card", שם: "merchant", ענף: "branch", פירוט: "details", סוג: "type", שער: "rate", עמלה: "fee" };
  const columns: Column[] = [];
  for (const item of row) {
    const w = item.str.trim();
    const name = w === "סכום" ? sums.shift() : w === "תאריך" ? dates.shift() : named[w];
    if (name) columns.push({ name, right: right(item) });
  }
  return { table, columns: columns.sort((a, b) => a.right - b.right) };
}

function cellsOf(row: PdfItem[], columns: Column[]): Map<string, PdfItem[]> {
  const cells = new Map<string, PdfItem[]>();
  for (const item of row) {
    const col = columns.find((c) => right(item) <= c.right + SLACK);
    if (col) cells.set(col.name, [...(cells.get(col.name) ?? []), item]);
  }
  return cells;
}

const text = (items: PdfItem[] | undefined) => (items ?? []).map((i) => i.str.trim()).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
const amountIn = (items: PdfItem[] | undefined) => (items ?? []).map((i) => numberOf(i.str)).find((v) => v !== null) ?? null;

function kindOf(merchant: string, card: string, details: string, amount: number): TxnKind {
  if (amount < 0) return "refund";
  if (/משיכת מזומנים/.test(merchant)) return "cash_withdrawal";
  if (/דמי כרטיס|עמלה/.test(merchant)) return "fee";
  if (/קבע/.test(card) || details.includes("הוראת קבע")) return "standing_order";
  if (details.includes("תשלום")) return "installment";
  return "purchase";
}

/** Isracard monthly statement PDF ("פרוט פעולותיך"): the domestic and the abroad tables, in shekels (spec v13 L6). */
export function parseIsracardPdf(items: readonly PdfItem[]): ParseResult {
  const rows = pdfRows(items);
  const warnings: string[] = [];
  const transactions: Transaction[] = [];
  let account = "isracard";
  let billingDate: string | null = null;
  let gross = 0;
  let net = 0;
  let totals = 0;
  let lastTotal = "";
  let lastGross = 0;
  let pending: Transaction[] = [];
  let table: { table: Table; columns: Column[] } | null = null;

  rows.forEach((row, n) => {
    const words = row.map((i) => i.str.trim());
    const line = words.join(" ");
    if (line.includes("פרוט פעולותיך")) billingDate ??= words.map(isoOf).find((d) => d !== null) ?? null;
    const ends = words.indexOf("בספרות:");
    if (line.includes("שמסתיים") && ends >= 0 && /^\d{4}$/.test(words[ends + 1] ?? "")) account = words[ends + 1]!;
    const header = headerColumns(row);
    if (header) { table = header; return; }
    if (!table) return;
    if (/^סה["״]?כ$/.test(words[0] ?? "") && words[1] === "חיוב") {
      // One total per charge date, rows may follow it; a reprinted line (same date and sum) counts once.
      const at = words.findIndex((w) => isoOf(w) !== null);
      const v = at >= 0 ? words.slice(at + 1).map(numberOf).find((x) => x !== null) ?? null : null;
      const key = `${words[at]}|${v}`;
      if (v === null) return;
      if (line.includes("בניכוי")) { net += v - lastGross; return; }
      if (key === lastTotal) return;
      gross += v; net += v; totals += 1; lastTotal = key; lastGross = v;
      // The rows above a total are charged on its date (statements can hold several charge dates).
      for (const t of pending) t.billingDate = isoOf(words[at]!);
      pending = [];
      return;
    }
    lastTotal = "";
    const cells = cellsOf(row, table.columns);
    const date = isoOf(text(cells.get("date")));
    if (!date) return; // second lines (city, phone), section titles, notes
    const merchant = text(cells.get("merchant"));
    const charge = amountIn(cells.get("charge"));
    const deal = amountIn(cells.get(table.table === "domestic" ? "amount" : "original"));
    const value = charge ?? deal;
    if (!merchant || value === null) { warnings.push(`row ${n + 1}: skipped (${merchant ? "no amount" : "no merchant"})`); return; }
    const symbol = (cells.get("original") ?? []).map((i) => i.str.trim()).find((s) => s in CURRENCY);
    const details = text(cells.get("details"));
    transactions.push({
      source: "isracard", account, date, billingDate: null, merchant, amount: value, currency: "ILS",
      originalAmount: deal !== null && deal !== value ? deal : null,
      originalCurrency: deal !== null && deal !== value ? (table.table === "abroad" && symbol ? CURRENCY[symbol]! : "ILS") : null,
      kind: kindOf(merchant, text(cells.get("card")) + text(cells.get("type")), details, value),
      reference: null, notes: details || null, provisional: false, row: n + 1,
    });
    pending.push(transactions[transactions.length - 1]!);
  });
  for (const t of transactions) { t.account = account; t.billingDate ??= billingDate; }
  if (!transactions.length) warnings.push("no transaction rows found");
  const sum = transactions.reduce((s, t) => s + t.amount, 0);
  if (totals && Math.abs(sum - gross) >= 0.01) warnings.push("rows do not add up to the printed totals");
  return { source: "isracard", account, transactions, statementTotal: totals ? Math.round(net * 100) / 100 : null, warnings };
}
