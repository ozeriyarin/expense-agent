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
import { loadAliases, loadTaxonomy, need } from "./context.js";

const allowed = new Map(
  (process.env["TELEGRAM_ALLOWED_USERS"] ?? "")
    .split(",")
    .map((p) => p.trim().split(":"))
    .filter((p) => p.length === 2 && /^\d+$/.test(p[0]!))
    .map(([id, name]) => [Number(id), name!] as const),
);
const dataDir = need("EXPENSE_DATA_DIR");
const taxonomy = loadTaxonomy(loadAliases(dataDir));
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
const chat = createChat({ db, core, tg, taxonomy, cached: cachedBlock(taxonomy, examples), allowed, today: () => israelToday(), log });

if (allowed.size === 0) console.log("TELEGRAM_ALLOWED_USERS is empty: every message is ignored. Send the bot a message and copy your id from the 'chat.ignored' line.");
console.log(`bot running for ${[...allowed.values()].join(", ") || "nobody"}; ${Object.values(taxonomy).reduce((s, l) => s + l.length, 0)} labels, ${examples.length} examples. Ctrl+C to stop.`);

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
