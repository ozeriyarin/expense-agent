// Usage: npm run bot   (long polling; no open port). Env: TELEGRAM_BOT_TOKEN, TELEGRAM_ALLOWED_USERS ("id:name,id:name"),
// EXPENSE_DATA_DIR, WORKBOOK_PATH (+ TAXONOMY_WORKBOOKS), DATABASE_URL, ANTHROPIC_API_KEY. Ctrl+C stops it.
import { join } from "node:path";
import { cachedBlock } from "../categorize/prompt.js";
import { createChat, israelToday } from "../chat/index.js";
import { createCore } from "../core/index.js";
import type { Provider, ProviderName } from "../core/types.js";
import { openDb } from "../db/client.js";
import { examplesFrom, readEvalSet } from "../eval/dataset.js";
import { AnthropicProvider, GeminiProvider } from "../providers/index.js";
import { BotApi } from "../telegram/api.js";
import { approveMonth } from "../month/index.js";
import { loadAliases, loadLedger, loadTaxonomy, need } from "./context.js";

const allowed = new Map(
  (process.env["TELEGRAM_ALLOWED_USERS"] ?? "")
    .split(",")
    .map((p) => p.trim().split(":"))
    .filter((p) => p.length === 2 && /^\d+$/.test(p[0]!))
    .map(([id, name]) => [Number(id), name!] as const),
);
const dataDir = need("EXPENSE_DATA_DIR");
const aliases = loadAliases(dataDir);
const taxonomy = loadTaxonomy(aliases);
const { ledger, skipped } = loadLedger(aliases);
if (skipped.length) console.log(`no year in the file name, not used for past months: ${skipped.join(", ")}`);
const examples = examplesFrom(readEvalSet(join(dataDir, "eval")));
const providers: Partial<Record<ProviderName, Provider>> = { anthropic: new AnthropicProvider() };
if (process.env["GEMINI_API_KEY"]) providers.gemini = new GeminiProvider();
const core = createCore({
  providers,
  budget: { softUsd: Number(process.env["BUDGET_SOFT_USD"] ?? 2), hardUsd: Number(process.env["BUDGET_HARD_USD"] ?? 3) },
});
const tg = new BotApi(need("TELEGRAM_BOT_TOKEN"));
const db = await openDb();
const log = (event: string, data: Record<string, unknown>) => console.log(new Date().toISOString(), event, JSON.stringify(data));
const chat = createChat({ db, core, tg, taxonomy, cached: cachedBlock(taxonomy, examples), allowed, today: () => israelToday(), ledger, log,
  // ✓ on a month's review copy: replace the workbook (backup kept), then reload the months the bot answers from.
  onApproveMonth: async (month) => {
    try {
      const reply = await approveMonth(db, month, need("WORKBOOK_PATH"), join(dataDir, "backups"), israelToday(), join(dataDir, "eval"));
      const fresh = loadLedger(aliases).ledger;
      ledger.clear();
      for (const [k, v] of fresh) ledger.set(k, v);
      log("month.approved", { month });
      return reply;
    } catch (error) {
      log("month.approve_failed", { month, message: error instanceof Error ? error.message : String(error) });
      return "ההחלפה נכשלה. אם הגיליון פתוח באקסל, סגור אותו ולחץ שוב.";
    }
  },
});

if (allowed.size === 0) console.log("TELEGRAM_ALLOWED_USERS is empty: every message is ignored. Send the bot a message and copy your id from the 'chat.ignored' line.");
console.log(`bot running for ${[...allowed.values()].join(", ") || "nobody"}; ${Object.values(taxonomy).reduce((s, l) => s + l.length, 0)} labels, ${examples.length} examples, ${ledger.size} workbook months. Ctrl+C to stop.`);

const stop = new AbortController();
process.on("SIGINT", () => stop.abort());
let offset = 0;
while (!stop.signal.aborted) {
  try {
    const updates = await tg.getUpdates(offset, 30, stop.signal);
    for (const u of updates) {
      offset = u.update_id + 1;
      try {
        await chat.handle(u);
      } catch (error) {
        log("chat.handler_error", { message: error instanceof Error ? error.message : String(error) });
      }
    }
  } catch (error) {
    if (stop.signal.aborted) break;
    log("telegram.poll_error", { message: error instanceof Error ? error.message : String(error) });
    await new Promise((r) => setTimeout(r, 5000));
  }
}
console.log(`stopped; spent ${core.budget.spentUsd.toFixed(4)} USD this session`);
