import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import * as XLSX from "xlsx";
import { parseCsv } from "../categorize/rules.js";
import { sheetTotals, type Ledger } from "../chat/ledger.js";
import { parseAliases, taxonomyFromSheets, type Aliases, type Taxonomy } from "../categorize/taxonomy.js";
import { HEBREW_MONTHS, snapshotOf } from "../eval/truth.js";

/** Shared setup for the CLIs: env, workbooks, aliases and the taxonomy. */
export function need(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`${name} is not set (see .env.example)`);
    process.exit(1);
  }
  return v;
}

export const readBook = (path: string) => XLSX.read(readFileSync(path), { type: "buffer", cellFormula: true });

/** The private alias seed `seed/label-aliases.csv`; read once by `npm run migrate:data`, the DB is the truth after. */
export function readAliasFile(dataDir: string): Aliases {
  const file = join(dataDir, "seed", "label-aliases.csv");
  return existsSync(file) ? parseAliases(parseCsv(readFileSync(file, "utf8"))) : new Map();
}

/**
 * Filled months of every workbook in TAXONOMY_WORKBOOKS (or WORKBOOK_PATH). A book's year is the first 20xx in its
 * file name ("הוצאות והכנסות 2026.xlsx", "sheet-2025-snapshot-..."); a book without one is skipped and reported.
 */
export function loadLedger(aliases: Aliases): { ledger: Ledger; skipped: string[] } {
  const books = (process.env["TAXONOMY_WORKBOOKS"] || need("WORKBOOK_PATH")).split(";").filter(Boolean);
  const ledger: Ledger = new Map();
  const skipped: string[] = [];
  for (const path of books) {
    const year = basename(path).match(/20\d\d/)?.[0];
    if (!year) { skipped.push(basename(path)); continue; }
    const wb = readBook(path);
    HEBREW_MONTHS.forEach((name, i) => {
      const t = wb.Sheets[name] ? sheetTotals(snapshotOf(wb.Sheets[name]), aliases) : null;
      if (t) ledger.set(`${year}-${String(i + 1).padStart(2, "0")}`, t);
    });
  }
  return { ledger, skipped };
}

/** Labels the owner used in every month sheet of TAXONOMY_WORKBOOKS (or WORKBOOK_PATH), aliases applied. */
export function loadTaxonomy(aliases: Aliases): Taxonomy {
  const books = (process.env["TAXONOMY_WORKBOOKS"] || need("WORKBOOK_PATH")).split(";").filter(Boolean);
  return taxonomyFromSheets(
    books.flatMap((p) => {
      const wb = readBook(p);
      return HEBREW_MONTHS.flatMap((m) => (wb.Sheets[m] ? [snapshotOf(wb.Sheets[m])] : []));
    }),
    aliases,
  );
}
