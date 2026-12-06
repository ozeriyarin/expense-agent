// Usage: npm run month -- <YYYY-MM> [--max-usd 0.5]     run (or continue) the month; stops where the owner is needed
//        npm run month -- explain <YYYY-MM> <check-id>   accept a failed gate check as a legitimate difference
//        npm run month -- status                         where every month stopped
// Env: EXPENSE_DATA_DIR, WORKBOOK_PATH, DATABASE_URL, ANTHROPIC_API_KEY; TELEGRAM_BOT_TOKEN to send, to TELEGRAM_CHAT_ID or else the first TELEGRAM_ALLOWED_USERS id
// the questions and the approval to Telegram (the running bot handles the taps).
import { join } from "node:path";
import { questionMessages } from "../chat/questions.js";
import { slotMessages } from "../month/slots.js";
import { createCore } from "../core/index.js";
import type { Provider, ProviderName } from "../core/types.js";
import { openDb } from "../db/client.js";
import { examplesFrom, readEvalSet } from "../eval/dataset.js";
import { explainCheck, runMonth, type MonthDeps } from "../month/index.js";
import { AnthropicProvider, GeminiProvider } from "../providers/index.js";
import { BotApi } from "../telegram/api.js";
import { loadAliases, loadTaxonomy, need } from "./context.js";

const [command, ...args] = process.argv.slice(2);
const db = await openDb();

if (command === "status") {
  const r = await db.execute("SELECT month, stage, updated_at FROM month_runs ORDER BY month");
  console.log(r.rows.map((x) => `${x["month"]}  ${String(x["stage"]).padEnd(10)} ${x["updated_at"]}`).join("\n") || "no month has run yet");
  process.exit(0);
}
if (command === "explain") {
  const [month, id] = args;
  if (!month || !id) { console.error("usage: month explain <YYYY-MM> <check-id>"); process.exit(1); }
  await explainCheck(db, month, id);
  console.log(`${month}: check ${id} marked explained; run the month again`);
  process.exit(0);
}

const month = command;
if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) { console.error("usage: month <YYYY-MM> [--max-usd 0.5] | explain <YYYY-MM> <check-id> | status"); process.exit(1); }
const flag = args.indexOf("--max-usd");
const maxUsd = flag >= 0 ? Number(args[flag + 1]) : 0.5;
if (!Number.isFinite(maxUsd) || maxUsd <= 0) { console.error("--max-usd needs a positive number"); process.exit(1); }

const dataDir = need("EXPENSE_DATA_DIR");
const providers: Partial<Record<ProviderName, Provider>> = {};
if (process.env["ANTHROPIC_API_KEY"]) providers.anthropic = new AnthropicProvider();
if (process.env["GEMINI_API_KEY"]) providers.gemini = new GeminiProvider();
const core = Object.keys(providers).length ? createCore({ providers, budget: { softUsd: maxUsd * 0.8, hardUsd: maxUsd } }) : undefined;

const token = process.env["TELEGRAM_BOT_TOKEN"];
// The owner's private chat with the bot has the owner's user id, so the first allowed user is the default chat.
const firstAllowed = /^\s*(\d+):/.exec(process.env["TELEGRAM_ALLOWED_USERS"] ?? "")?.[1];
const chatId = Number(process.env["TELEGRAM_CHAT_ID"] || firstAllowed || NaN);
const tg = token && Number.isFinite(chatId) ? new BotApi(token) : null;
const notify: MonthDeps["notify"] = tg
  ? {
      questions: async (txnIds) => {
        const messages = await questionMessages(db, txnIds);
        for (const m of messages) await tg.sendMessage(chatId, m.text, m.buttons);
        return messages.length;
      },
      approval: async (m, text) => { await tg.sendMessage(chatId, text, [[{ text: "✓ אשר והחלף", data: `M:${m}:ok` }, { text: "✗ לא עכשיו", data: `M:${m}:no` }]]); },
      slots: async (ids) => {
        const messages = await slotMessages(db, ids);
        for (const m of messages) await tg.sendMessage(chatId, m.text, m.buttons);
        return messages.length;
      },
    }
  : undefined;

const result = await runMonth(month, {
  db, dataDir, workbookPath: need("WORKBOOK_PATH"), taxonomy: loadTaxonomy(loadAliases(dataDir)),
  examples: examplesFrom(readEvalSet(join(dataDir, "eval"))), ...(core && { core }), ...(notify && { notify }),
  log: (line) => console.log(line),
}).catch((error: unknown) => {
  // Excel locks an open workbook on Windows; say which file to close instead of a stack trace.
  const e = error as { code?: string; path?: string };
  if (e.code === "EBUSY" || e.code === "EPERM") { console.error(`${e.path ?? "the workbook"} is open (probably in Excel). Close it and run again.`); process.exit(1); }
  throw error;
});
console.log(`\n${month}: stage ${result.stage}\n${result.message}`);
for (const c of result.checks ?? []) if (c.status !== "pass") console.log(`  [${c.status}] ${c.id}: ${c.title}${c.details.length ? `\n    ${c.details.slice(0, 8).join("\n    ")}` : ""}`);
if (core) console.log(`spent ${core.budget.spentUsd.toFixed(4)} USD (cap ${maxUsd})`);
if (!tg) console.log("Telegram not configured (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID): nothing was sent.");
