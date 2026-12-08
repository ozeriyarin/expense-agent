// Usage (API keys from the env file; spend goes to call_log so the monthly cap counts it):
//   npm run eval:chat                                       estimate only, no model call
//   npm run eval:chat -- run --max-usd <usd> [--repeat N] [--down anthropic] [--tag <name>]
// Writes evals/results/<tag>.md and .json; exit 0 all passed, 2 some flaky, 1 any failed.
import { mkdirSync, writeFileSync } from "node:fs";
import { cachedBlock } from "../categorize/prompt.js";
import { CHAT_SYSTEM, GUARD_SYSTEM } from "../chat/prompt.js";
import { createCore, LADDERS, type CallLogEntry, type Provider, type ProviderName } from "../core/index.js";
import { costOf } from "../core/pricing.js";
import { openDb } from "../db/client.js";
import { callLogger } from "../db/spend.js";
import { CHAT_CASES, EVAL_TAXONOMY } from "../eval/chat-cases.js";
import { exitCodeOf, formatFlowReport, runFlowEval } from "../eval/chat-run.js";
import { approxTokens } from "../eval/run.js";
import { AnthropicProvider, GeminiProvider } from "../providers/index.js";

const [command, ...args] = process.argv.slice(2);
const arg = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const repeat = Math.max(1, Number(arg("--repeat") ?? 1));
const down = arg("--down") ?? null;
const tag = arg("--tag") ?? `${new Date().toISOString().slice(0, 10)}${down ? `-${down}-down` : ""}`;

// Per scored message: one guard call and one chat call; prior turns cost the same. 1.5x margin as in the other eval.
const turns = CHAT_CASES.reduce((s, c) => s + 1 + (c.priorTurns?.length ?? 0), 0) * repeat;
// Priced on the first rung left after --down; a fallback rung is counted as reading the prefix uncached.
const rung = LADDERS.chat.find((r) => r.provider !== down)!;
const model = rung.model;
const cached = rung === LADDERS.chat[0];
const prefix = approxTokens(CHAT_SYSTEM + cachedBlock(EVAL_TAXONOMY, []));
const perTurn = costOf({ inputTokens: 80 + (cached ? 0 : prefix), outputTokens: 150, cacheReadTokens: cached ? prefix : 0, cacheWriteTokens: 0 }, model)
  + costOf({ inputTokens: approxTokens(GUARD_SYSTEM) + 60, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0 }, model);
const estimate = 1.5 * (turns * perTurn + costOf({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: prefix }, model));
console.log(`chat eval: ${CHAT_CASES.length} cases x${repeat}, ${turns} turns${down ? `, ${down} down` : ""}; estimate ${estimate.toFixed(4)} USD`);

if (command !== "run") {
  console.log("no model was called. Real run: npm run eval:chat -- run --max-usd <usd> [--repeat N] [--down anthropic] [--tag name]");
  process.exit(0);
}
const maxUsd = Number(arg("--max-usd"));
if (!Number.isFinite(maxUsd) || maxUsd <= 0 || estimate > maxUsd) {
  console.error(`run needs --max-usd at or above the estimate (${estimate.toFixed(4)} USD)`);
  process.exit(1);
}
const providers: Partial<Record<ProviderName, Provider>> = {};
if (down !== "anthropic") providers.anthropic = new AnthropicProvider();
if (down !== "gemini" && process.env["GEMINI_API_KEY"]) providers.gemini = new GeminiProvider();
if (Object.keys(providers).length === 0) {
  console.error("no provider left (is GEMINI_API_KEY set?)");
  process.exit(1);
}
const calls: CallLogEntry[] = [];
// The production ladders and budget hooks; the cap here is this run's own, not the bot's monthly one.
const record = callLogger(await openDb());
const core = createCore({ providers, budget: { softUsd: maxUsd * 0.8, hardUsd: maxUsd }, log: async (e) => { calls.push(e); await record(e); } });
const report = await runFlowEval(core, calls, CHAT_CASES, { repeat, tag, down });
mkdirSync("evals/results", { recursive: true });
writeFileSync(`evals/results/${tag}.json`, `${JSON.stringify(report, null, 2)}\n`, "utf8");
writeFileSync(`evals/results/${tag}.md`, `${formatFlowReport(report)}\n`, "utf8");
console.log(`${formatFlowReport(report)}\n\nreport: evals/results/${tag}.md`);
process.exit(exitCodeOf(report));
