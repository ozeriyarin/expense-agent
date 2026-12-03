import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as XLSX from "xlsx";
import { parseCsv } from "../categorize/rules.js";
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

export function loadAliases(dataDir: string): Aliases {
  const file = join(dataDir, "seed", "label-aliases.csv");
  return existsSync(file) ? parseAliases(parseCsv(readFileSync(file, "utf8"))) : new Map();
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
