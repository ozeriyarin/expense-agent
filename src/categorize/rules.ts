import { normLabel } from "../export/month-sheet.js";

const INCOME = "הכנסות";

/**
 * One merchant-map line (private seed, `EXPENSE_DATA_DIR/seed/merchant-map.csv`).
 * Scope, most specific first: `txnHash` (one transaction), pattern + `amount`, pattern only.
 * An empty category means "not an expense line" (the row stays in the DB only).
 */
export interface Rule {
  pattern: string;
  amount: number | null;
  txnHash: string | null;
  category: string;
  subcategory: string;
  note: string;
}

export const RULE_HEADER = ["merchant_pattern", "amount", "txn_hash", "category", "subcategory", "note"] as const;
const LEGACY_HEADER = ["merchant_pattern", "category", "subcategory", "note"];

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i += 1; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i += 1;
      row.push(field); field = "";
      if (row.some((f) => f !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f !== "")) rows.push(row);
  return rows;
}

const quote = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

export function parseRules(text: string): Rule[] {
  const [header, ...lines] = parseCsv(text);
  if (!header) return [];
  const names = header.map((h) => h.trim());
  const legacy = names.join(",") === LEGACY_HEADER.join(",");
  if (!legacy && names.join(",") !== RULE_HEADER.join(",")) throw new Error(`merchant map: unknown header ${names.join(",")}`);
  return lines.map((f, i) => {
    const get = (name: string) => (f[names.indexOf(name)] ?? "").trim();
    const amountText = legacy ? "" : get("amount");
    const amount = amountText === "" ? null : Number(amountText);
    if (amount !== null && !Number.isFinite(amount)) throw new Error(`merchant map line ${i + 2}: bad amount`);
    return {
      pattern: get("merchant_pattern"),
      amount,
      txnHash: legacy ? null : get("txn_hash") || null,
      category: get("category"),
      subcategory: get("subcategory"),
      note: get("note"),
    };
  });
}

export function serializeRules(rules: readonly Rule[]): string {
  const lines = rules.map((r) =>
    [r.pattern, r.amount === null ? "" : String(r.amount), r.txnHash ?? "", r.category, r.subcategory, r.note].map(quote).join(","),
  );
  return [RULE_HEADER.join(","), ...lines].join("\n") + "\n";
}

export interface RuleTarget {
  merchant: string;
  amount: number;
  txnHash: string;
}

/** Most specific rule wins: transaction, then merchant + amount, then the longest matching merchant pattern of the same direction. */
export function matchRule(rules: readonly Rule[], t: RuleTarget): Rule | null {
  const byTxn = rules.find((r) => r.txnHash !== null && r.txnHash === t.txnHash);
  if (byTxn) return byTxn;
  const merchant = normLabel(t.merchant);
  const hits = rules.filter((r) => r.txnHash === null && r.pattern !== "" && merchant.includes(normLabel(r.pattern)));
  // A merchant rule without an amount covers one direction only (decision 2026-12-03): income rules take money in,
  // every other rule takes money out. Money in from an expense merchant (a refund, a reimbursement) goes to the model.
  const sameDirection = (r: Rule) => r.amount !== null || r.category === "" || (r.category === INCOME ? t.amount < 0 : t.amount > 0);
  const withAmount = hits.filter((r) => r.amount !== null && Math.abs(r.amount - t.amount) < 0.005);
  const pool = withAmount.length > 0 ? withAmount : hits.filter((r) => r.amount === null && sameDirection(r));
  return pool.sort((a, b) => normLabel(b.pattern).length - normLabel(a.pattern).length)[0] ?? null;
}
