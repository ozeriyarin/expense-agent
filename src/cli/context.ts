import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as XLSX from "xlsx";
import { parseCsv } from "../categorize/rules.js";
import { parseAliases, taxonomyFromSheets, type Aliases, type Taxonomy } from "../categorize/taxonomy.js";
import { createCore, tracerFromEnv, type Core } from "../core/index.js";
import type { Provider, ProviderName } from "../core/types.js";
import type { Db } from "../db/client.js";
import { callLogger, monthSpendSync } from "../db/spend.js";
import { HEBREW_MONTHS, snapshotOf } from "../eval/truth.js";
import { AnthropicProvider, GeminiProvider } from "../providers/index.js";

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

/** TELEGRAM_ALLOWED_USERS "id:name,id:name" → id → name; the first id is the owner. */
export function allowedUsers(): Map<number, string> {
  return new Map(
    (process.env["TELEGRAM_ALLOWED_USERS"] ?? "")
      .split(",")
      .map((p) => p.trim().split(":"))
      .filter((p) => p.length === 2 && /^\d+$/.test(p[0]!))
      .map(([id, name]) => [Number(id), name!] as const),
  );
}

/**
 * The model core for the bot and the cloud service. The cap is per calendar month (spec v6 D9): every call is logged
 * in call_log and the month's total is read back before each call, so a restart or another process cannot reset it.
 */
export async function appCore(db: Db): Promise<Core> {
  const providers: Partial<Record<ProviderName, Provider>> = { anthropic: new AnthropicProvider() };
  if (process.env["GEMINI_API_KEY"]) providers.gemini = new GeminiProvider();
  const core = createCore({
    providers,
    budget: { softUsd: Number(process.env["BUDGET_SOFT_USD"] ?? 2), hardUsd: Number(process.env["BUDGET_HARD_USD"] ?? 3) },
    log: callLogger(db),
    syncSpend: monthSpendSync(db),
    tracer: tracerFromEnv(),
  });
  core.budget.syncTo(await monthSpendSync(db)());
  return core;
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
