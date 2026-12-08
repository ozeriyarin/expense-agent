// Usage (WORKBOOK_PATH or TAXONOMY_WORKBOOKS from the env file):
//   npm run eval:chat                     estimate only, no model call
//   npm run eval:chat -- run --max-usd <usd>   the real run on the chat step's first rung (spends money)
import { cachedBlock } from "../categorize/prompt.js";
import { CHAT_SYSTEM } from "../chat/prompt.js";
import { createCore, LADDERS, type CallLogEntry } from "../core/index.js";
import { costOf } from "../core/pricing.js";
import { loadAliases } from "../db/aliases.js";
import { openDb } from "../db/client.js";
import { callLogger } from "../db/spend.js";
import { CHAT_CASES } from "../eval/chat-cases.js";
import { formatChatReport, runChatEval } from "../eval/chat-run.js";
import { examplesFrom, loadEvalSet } from "../eval/dataset.js";
import { approxTokens } from "../eval/run.js";
import { AnthropicProvider } from "../providers/index.js";
import { loadTaxonomy } from "./context.js";

const [command, ...args] = process.argv.slice(2);
const db = await openDb();
const cached = cachedBlock(loadTaxonomy(await loadAliases(db)), examplesFrom(await loadEvalSet(db)));
const rung = LADDERS.chat[0]!;
// One cache write, then a cache read, about 60 user tokens and 150 output tokens per case; 1.5x margin as in eval.
const prefix = approxTokens(CHAT_SYSTEM + cached);
const n = CHAT_CASES.length;
const estimate = 1.5 * costOf({ inputTokens: 60 * n, outputTokens: 150 * n, cacheReadTokens: prefix * (n - 1), cacheWriteTokens: prefix }, rung.model);
console.log(`chat eval: ${n} invented cases on ${rung.model}; prefix about ${prefix} tokens; estimate ${estimate.toFixed(4)} USD`);

if (command !== "run") {
  console.log("no model was called. Real run: npm run eval:chat -- run --max-usd <usd>");
  process.exit(0);
}
const flag = args.indexOf("--max-usd");
const maxUsd = flag >= 0 ? Number(args[flag + 1]) : NaN;
if (!Number.isFinite(maxUsd) || maxUsd <= 0 || estimate > maxUsd) {
  console.error(`run needs --max-usd at or above the estimate (${estimate.toFixed(4)} USD)`);
  process.exit(1);
}
const log: CallLogEntry[] = [];
const record = callLogger(db);
const core = createCore({
  providers: { anthropic: new AnthropicProvider() },
  budget: { softUsd: maxUsd * 0.8, hardUsd: maxUsd },
  // Only the first rung, so a miss is the model's and not hidden by a fallback.
  ladders: { ...LADDERS, chat: [{ ...rung, maxRetries: Math.min(rung.maxRetries, 1) }] },
  log: async (e) => { log.push(e); await record(e); },
});
console.log(formatChatReport(await runChatEval(core, cached, CHAT_CASES, log)));
process.exit(0);
