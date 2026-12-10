// Usage (EXPENSE_DATA_DIR and WORKBOOK_PATH from the env file or the environment):
//   npm run eval                                   estimate + prompt preview, no model call
//   npm run eval -- build <YYYY-MM> <exportsDir>   owner-confirmed rows of one month from the workbook + exports
//   npm run eval -- run --max-usd <usd>            the real matrix run (spends money; refused above the cap)
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as XLSX from "xlsx";
import { buildRequest, cachedBlock } from "../categorize/prompt.js";
import { aliasLabel, taxonomyFromSheets, type Aliases } from "../categorize/taxonomy.js";
import type { Provider, ProviderName } from "../core/types.js";
import { loadAliases } from "../db/aliases.js";
import { callLogger } from "../db/spend.js";
import { active, dedup } from "../dedup/index.js";
import { examplesFrom, loadEvalSet, saveEvalMonth, splitByMerchant } from "../eval/dataset.js";
import { LADDERS } from "../core/ladders.js";
import { estimateEval, formatMisses, formatReport, onlyModels, onlyProviders, ruleConflicts, runEval, testPairs } from "../eval/run.js";
import { parseRules } from "../categorize/rules.js";
import { openDb } from "../db/client.js";
import { loadRules } from "../db/rules.js";
import { HEBREW_MONTHS, matchTruth, sheetLines, sheetNameOf, snapshotOf } from "../eval/truth.js";
import { parseExport, type Transaction } from "../parsers/index.js";
import { bookFor } from "../store/workbooks.js";
import { AnthropicProvider, GeminiProvider } from "../providers/index.js";
import { embedderFromEnv } from "../providers/voyage.js";
import { similarHints } from "../db/merchant-vectors.js";
import { normLabel } from "../export/month-sheet.js";

function need(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`${name} is not set (see .env.example)`);
    process.exit(1);
  }
  return v;
}
const dataDir = need("EXPENSE_DATA_DIR");
const reportsDir = join(dataDir, "reports");
const readBook = (path: string) => XLSX.read(readFileSync(path), { type: "buffer", cellFormula: true });
const [command, ...args] = process.argv.slice(2);
// The eval set and the aliases live in the DB (spec v6-deploy D2); `npm run migrate:data` moved the files there.
const db = await openDb();
const aliases: Aliases = await loadAliases(db);

if (command === "build") {
  const [month, exportsDir] = args;
  if (!month || !/^\d{4}-\d{2}$/.test(month) || !exportsDir) {
    console.error("usage: eval build <YYYY-MM> <exportsDir>");
    process.exit(1);
  }
  const files = readdirSync(exportsDir).filter((f) => f.endsWith(".xlsx") && !f.startsWith("_"));
  const parsed = files.map((f) => ({ file: f, ...parseExport(join(exportsDir, f)) }));
  const statementTotals = parsed.flatMap((p) => (p.statementTotal === null ? [] : [{ source: p.source, total: p.statementTotal }]));
  // Month rule (decision 2026-12-01): dated in the month, plus installments of earlier purchases charged in it.
  const rows: Transaction[] = active(dedup(parsed.flatMap((p) => p.transactions.map((t) => ({ ...t, file: p.file }))), { statementTotals })).filter(
    (t) => t.date.startsWith(month) || (t.kind === "installment" && t.date < `${month}-01`),
  );
  const ws = readBook(bookFor(need("WORKBOOK_PATH").replace(/\\/g, "/"), month)).Sheets[sheetNameOf(month)];
  if (!ws) {
    console.error(`no sheet ${sheetNameOf(month)} in the workbook`);
    process.exit(1);
  }
  const read = sheetLines(ws);
  const unreadable = read.unreadable;
  const lines = read.lines.map((l) => ({ ...l, subcategory: aliasLabel(aliases, l.category, l.subcategory) }));
  const r = matchTruth(month, rows, lines);
  const { archived } = await saveEvalMonth(db, month, r.truth);
  console.log(`${month}: ${files.length} exports, ${rows.length} rows; sheet lines ${lines.length} (${unreadable} unreadable formulas)`);
  console.log(`components ${r.components}: matched ${r.truth.length}, ambiguous ${r.ambiguous}, unmatched ${r.unmatched}`);
  if (archived.length) console.log(`rolling set: archived ${archived.join(", ")}`);
  process.exit(0);
}

const books = (process.env["TAXONOMY_WORKBOOKS"] || need("WORKBOOK_PATH")).split(";").filter(Boolean);
const taxonomy = taxonomyFromSheets(
  books.flatMap((p) => {
    const wb = readBook(p);
    return HEBREW_MONTHS.flatMap((m) => (wb.Sheets[m] ? [snapshotOf(wb.Sheets[m])] : []));
  }),
  aliases,
);
const all = await loadEvalSet(db);
if (all.length === 0) {
  console.error(`no eval months in the DB; run "eval build" (or "npm run migrate:data") first`);
  process.exit(1);
}
const { train, test } = splitByMerchant(all);
const examples = examplesFrom(train);
// --providers anthropic,gemini limits both the estimate and the run to those rungs (default: every provider).
const pFlag = args.indexOf("--providers");
const only = (pFlag >= 0 ? (args[pFlag + 1] ?? "") : "anthropic,gemini").split(",").filter(Boolean) as ProviderName[];
// --models haiku keeps only the rungs whose model id contains a listed part (cheap A/B runs, spec v10 E5).
const mFlag = args.indexOf("--models");
const ladders = mFlag >= 0 ? onlyModels(onlyProviders(LADDERS, only), (args[mFlag + 1] ?? "").split(",").filter(Boolean)) : onlyProviders(LADDERS, only);
const estimate = estimateEval(test, taxonomy, examples, ladders);
const months = [...new Set(all.map((r) => r.month))].sort();

console.log(`eval set: ${months.join(", ")}; ${all.length} rows -> ${examples.length} examples, ${test.length} test rows (${estimate.pairs} unique pairs, ${estimate.calls} calls per rung)`);
console.log(`labels in taxonomy: ${Object.values(taxonomy).reduce((s, l) => s + l.length, 0)}; cached prefix about ${estimate.prefixTokens} tokens`);
for (const r of estimate.perRung) console.log(`  ${r.step.padEnd(10)} ${r.model.padEnd(18)} about ${r.usd.toFixed(4)} USD`);
console.log(`estimated full matrix: ${estimate.totalUsd.toFixed(4)} USD (1.5x margin)`);

// Rules live in the DB once seeded (decision 2026-12-03); before the seed, the private CSV is the source.
const stored = await loadRules(db);
const rules = stored.length > 0 ? stored : parseRules(readFileSync(join(dataDir, "seed", "merchant-map.csv"), "utf8"));
console.log(`rules from ${stored.length > 0 ? "the DB" : "the merchant-map CSV (not seeded yet)"}`);
const rc = ruleConflicts(all, rules);
mkdirSync(reportsDir, { recursive: true });
const rcFile = join(reportsDir, "eval-rule-conflicts.md");
writeFileSync(rcFile, ["| Month | Merchant | Amount | Rule says | Sheet says |", "|---|---|---|---|---|",
  ...rc.conflicts.map((c) => `| ${c.row.month} | ${c.row.merchant} | ${c.row.amount} | ${c.rule.category} / ${c.rule.subcategory} | ${c.row.category} / ${c.row.subcategory} |`)].join("\n") + "\n", "utf8");
console.log(`merchant map: covers ${rc.covered} eval rows, disagrees with the sheet on ${rc.conflicts.length} (private list: ${rcFile})`);

if (command !== "run") {
  const req = buildRequest(cachedBlock(taxonomy, examples), testPairs(test).slice(0, 20).map((p) => p.prompt));
  const preview = join(reportsDir, "eval-prompt-preview.txt");
  writeFileSync(preview, `=== system ===\n${req.system}\n\n=== cached ===\n${req.cached}\n\n=== user (first batch) ===\n${req.user}\n`, "utf8");
  console.log(`prompt preview (private): ${preview}\nno model was called. Real run: npm run eval -- run --max-usd <usd>`);
  process.exit(0);
}

const flag = args.indexOf("--max-usd");
const maxUsd = flag >= 0 ? Number(args[flag + 1]) : NaN;
if (!Number.isFinite(maxUsd) || maxUsd <= 0) {
  console.error("run needs --max-usd <usd>");
  process.exit(1);
}
if (estimate.totalUsd > maxUsd) {
  console.error(`estimate ${estimate.totalUsd.toFixed(4)} USD is above --max-usd ${maxUsd}; refusing`);
  process.exit(1);
}
const providers: Partial<Record<ProviderName, Provider>> = {};
if (only.includes("anthropic") && process.env["ANTHROPIC_API_KEY"]) providers.anthropic = new AnthropicProvider();
if (only.includes("gemini") && process.env["GEMINI_API_KEY"]) providers.gemini = new GeminiProvider();
if (only.includes("gemini") && !providers.gemini) console.log("GEMINI_API_KEY not set: Gemini rungs are skipped");
// --hints: each test merchant gets its close train merchants as "similar" (spec v10 E3a); test merchants are left out.
let hints: Map<string, string[]> | undefined;
if (args.includes("--hints")) {
  const embedder = embedderFromEnv(callLogger(db));
  if (!embedder) { console.error("--hints needs VOYAGE_API_KEY and the vectors from npm run embed"); process.exit(1); }
  const testMerchants = new Set(test.map((t) => normLabel(t.merchant)));
  hints = await similarHints(db, embedder, test.map((t) => ({ merchant: t.merchant, direction: t.amount < 0 ? "in" as const : "out" as const })), { except: testMerchants });
  console.log(`hints for ${hints.size} of ${new Set(test.map((t) => normLabel(t.merchant))).size} test merchants`);
}
const reports = await runEval({ test, taxonomy, examples, providers, hardUsd: maxUsd, ladders, record: callLogger(db), ...(hints && { hints }) });
const table = formatReport(reports);
const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
const out = join(reportsDir, `eval-${stamp}.md`);
const errors = join(reportsDir, `eval-errors-${stamp}.md`);
writeFileSync(out, `# Categorizer eval${hints ? " with similar-merchant hints" : ""}\n\nMonths: ${months.join(", ")}. Test pairs: ${estimate.pairs}.\n\n${table}\n`, "utf8");
writeFileSync(errors, `# Categorizer eval misses (private)\n\n${formatMisses(reports)}\n`, "utf8");
console.log(`${table}\n\nspent ${reports.reduce((s, r) => s + r.costUsd, 0).toFixed(4)} USD; report: ${out}; misses: ${errors}`);
