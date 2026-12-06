// Usage: npm run bot   (long polling; no open port). Env: TELEGRAM_BOT_TOKEN, TELEGRAM_ALLOWED_USERS ("id:name,id:name"),
// EXPENSE_DATA_DIR, WORKBOOK_PATH (+ TAXONOMY_WORKBOOKS), DATABASE_URL, ANTHROPIC_API_KEY. Ctrl+C stops it.
import { join } from "node:path";
import { cachedBlock } from "../categorize/prompt.js";
import { createChat, israelToday } from "../chat/index.js";
import { createCore } from "../core/index.js";
import type { Provider, ProviderName } from "../core/types.js";
import { openDb } from "../db/client.js";
import { loadAliases } from "../db/aliases.js";
import { callLogger, monthSpendSync } from "../db/spend.js";
import { loadExtraLabels, mergeExtraLabels } from "../db/extra-labels.js";
import { examplesFrom, loadEvalSet } from "../eval/dataset.js";
import { AnthropicProvider, GeminiProvider } from "../providers/index.js";
import { LocalStore, localFile } from "../store/index.js";
import { BotApi } from "../telegram/api.js";
import { approveMonth, runMonth } from "../month/index.js";
import { telegramNotify } from "../month/notify.js";
import { markReminded, reminderDue, reminderText } from "../month/reminder.js";
import { loadLedger, loadTaxonomy, need } from "./context.js";

const allowed = new Map(
  (process.env["TELEGRAM_ALLOWED_USERS"] ?? "")
    .split(",")
    .map((p) => p.trim().split(":"))
    .filter((p) => p.length === 2 && /^\d+$/.test(p[0]!))
    .map(([id, name]) => [Number(id), name!] as const),
);
const dataDir = need("EXPENSE_DATA_DIR");
const exports = new LocalStore(join(dataDir, "exports"));
const { store: books, key: workbook } = localFile(need("WORKBOOK_PATH"));
const book = { books, workbook };
const db = await openDb();
const aliases = await loadAliases(db);
// Labels made with ➕ in months not yet closed come back into the menus (spec v6 D10).
const taxonomy = mergeExtraLabels(loadTaxonomy(aliases), await loadExtraLabels(db));
const { ledger, skipped } = loadLedger(aliases);
if (skipped.length) console.log(`no year in the file name, not used for past months: ${skipped.join(", ")}`);
const examples = examplesFrom(await loadEvalSet(db));
const providers: Partial<Record<ProviderName, Provider>> = { anthropic: new AnthropicProvider() };
if (process.env["GEMINI_API_KEY"]) providers.gemini = new GeminiProvider();
// The cap is per calendar month (spec v6 D9): every call is logged in call_log and the month's total is read back
// before each call, so a restart or a monthly run in another window cannot reset it.
const core = createCore({
  providers,
  budget: { softUsd: Number(process.env["BUDGET_SOFT_USD"] ?? 2), hardUsd: Number(process.env["BUDGET_HARD_USD"] ?? 3) },
  log: callLogger(db),
  syncSpend: monthSpendSync(db),
});
core.budget.syncTo(await monthSpendSync(db)());
const tg = new BotApi(need("TELEGRAM_BOT_TOKEN"));
const log = (event: string, data: Record<string, unknown>) => console.log(new Date().toISOString(), event, JSON.stringify(data));
const chat = createChat({ db, core, tg, taxonomy, cached: cachedBlock(taxonomy, examples), allowed, today: () => israelToday(), ledger, log,
  // ✓ on a month's review copy: replace the workbook (backup kept), then reload the months the bot answers from.
  onApproveMonth: async (month) => {
    try {
      const reply = await approveMonth(db, month, { ...book, backups: new LocalStore(join(dataDir, "backups")) }, israelToday());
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
  exports,
  // ▶ after the uploads: the same run as `npm run month`, talking to the chat that tapped.
  onRunMonth: async (month, chatId) => {
    try {
      const result = await runMonth(month, {
        db, exports, ...book, taxonomy, examples: examplesFrom(await loadEvalSet(db)), core,
        notify: telegramNotify(db, tg, chatId), log: (line) => log("month.run", { month, line }),
      });
      log("month.run_stage", { month, stage: result.stage });
      const failed = (result.checks ?? []).filter((c) => c.status === "fail").map((c) => `• ${c.title}`);
      if (result.stage === "gate") return ["בדיקת השלמות נכשלה:", ...failed].join("\n");
      return result.stage === "review" || result.stage === "questions" || result.stage === "slots" ? "הריצה עצרה, ההודעות למעלה." : result.message;
    } catch (error) {
      const e = error as { code?: string };
      log("month.run_failed", { month, message: error instanceof Error ? error.message : String(error) });
      return e.code === "EBUSY" || e.code === "EPERM" ? "הגיליון פתוח באקסל. סגור אותו ולחץ ▶ שוב." : "הריצה נכשלה, הפרטים בלוג.";
    }
  },
});

// On the 1st (Israel time) the owner gets the reminder for the month that ended, once; checked every 30 minutes.
const ownerChat = [...allowed.keys()][0];
async function remind(): Promise<void> {
  if (ownerChat === undefined) return;
  const month = await reminderDue(db, israelToday());
  if (!month) return;
  await tg.sendMessage(ownerChat, reminderText(month));
  await markReminded(db, month);
  log("month.reminded", { month });
}
void remind().catch((error) => log("month.remind_failed", { message: String(error) }));
const reminderTimer = setInterval(() => { remind().catch((error) => log("month.remind_failed", { message: String(error) })); }, 30 * 60 * 1000);

if (allowed.size === 0) console.log("TELEGRAM_ALLOWED_USERS is empty: every message is ignored. Send the bot a message and copy your id from the 'chat.ignored' line.");
console.log(`bot running for ${[...allowed.values()].join(", ") || "nobody"}; ${Object.values(taxonomy).reduce((s, l) => s + l.length, 0)} labels, ${examples.length} examples, ${ledger.size} workbook months; ${core.budget.spentUsd.toFixed(4)} of ${core.budget.hardUsd} USD spent this month. Ctrl+C to stop.`);

const stop = new AbortController();
process.on("SIGINT", () => { stop.abort(); clearInterval(reminderTimer); });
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
console.log(`stopped; ${core.budget.spentUsd.toFixed(4)} USD spent this month`);
