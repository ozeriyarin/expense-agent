// npm run label: hand-filled months labelled from the sheet (spec v13); usage in docs/cli.md
import { join } from "node:path";
import { createCore, tracerFromEnv } from "../core/index.js";
import type { Provider, ProviderName } from "../core/types.js";
import { openDb } from "../db/client.js";
import { loadAliases } from "../db/aliases.js";
import { loadExtraLabels, mergeExtraLabels } from "../db/extra-labels.js";
import { callLogger } from "../db/spend.js";
import { examplesFrom, loadEvalSet } from "../eval/dataset.js";
import { estimateLabel, labelMonth, type LabelDeps } from "../month/label.js";
import { telegramNotify } from "../month/notify.js";
import { AnthropicProvider, GeminiProvider } from "../providers/index.js";
import { LocalStore, localFile } from "../store/index.js";
import { BotApi } from "../telegram/api.js";
import { loadTaxonomy, need } from "./context.js";

const args = process.argv.slice(2);
const month = args[0];
if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) { console.error("usage: label <YYYY-MM> [--estimate] [--close] [--max-usd 0.3]"); process.exit(1); }
const flag = args.indexOf("--max-usd");
const maxUsd = flag >= 0 ? Number(args[flag + 1]) : 0.3;
if (!Number.isFinite(maxUsd) || maxUsd <= 0) { console.error("--max-usd needs a positive number"); process.exit(1); }

const db = await openDb();
const aliases = await loadAliases(db);
const { store: books, key: workbook } = localFile(need("WORKBOOK_PATH"));
const base = {
  db, exports: new LocalStore(join(need("EXPENSE_DATA_DIR"), "exports")), books, workbook, aliases, today: new Date().toISOString().slice(0, 10),
  taxonomy: mergeExtraLabels(loadTaxonomy(aliases), await loadExtraLabels(db)), examples: examplesFrom(await loadEvalSet(db)), log: (line: string) => console.log(line),
};

if (args.includes("--estimate")) {
  const e = await estimateLabel(month, base);
  if ("stage" in e) { console.log(`${month}: ${e.message}`); process.exit(0); }
  console.log(`${month}: ${e.matched} rows from the sheet, ${e.ruleCovered} by merchant rules, ${e.leftovers} for the model (${e.estimate.calls} calls)`);
  console.log(`estimate: at most ${e.estimate.totalUsd.toFixed(4)} USD (first rung of categorize and escalate, no past-months lookup); nothing was written`);
  process.exit(0);
}

const providers: Partial<Record<ProviderName, Provider>> = {};
if (process.env["ANTHROPIC_API_KEY"]) providers.anthropic = new AnthropicProvider();
if (process.env["GEMINI_API_KEY"]) providers.gemini = new GeminiProvider();
const core = Object.keys(providers).length ? createCore({ providers, budget: { softUsd: maxUsd * 0.8, hardUsd: maxUsd }, log: callLogger(db), tracer: tracerFromEnv() }) : undefined;
const token = process.env["TELEGRAM_BOT_TOKEN"];
const firstAllowed = /^\s*(\d+):/.exec(process.env["TELEGRAM_ALLOWED_USERS"] ?? "")?.[1];
const chatId = Number(process.env["TELEGRAM_CHAT_ID"] || firstAllowed || NaN);
const tg = token && Number.isFinite(chatId) ? new BotApi(token) : null;
const notify = tg ? telegramNotify(db, tg, chatId) : undefined;

const deps: LabelDeps = { ...base, ...(core && { core }), ...(notify && { notify }) };
const result = await labelMonth(month, deps, args.includes("--close"));
console.log(`\n${month}: stage ${result.stage}\n${result.message}`);
for (const d of result.diffs) console.log(`  ${d.category} / ${d.subcategory}: sheet ${d.sheet}, labelled rows ${d.db}`);
if (core) console.log(`spent ${core.budget.spentUsd.toFixed(4)} USD (cap ${maxUsd})`);
