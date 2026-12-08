import { chatRequest, type Intent } from "../chat/prompt.js";
import type { CallLogEntry, Core } from "../core/index.js";
import { CHAT_TODAY, type ChatCase } from "./chat-cases.js";

export interface ChatMiss { message: string; field: string; expected: unknown; got: unknown }

export interface ChatReport {
  cases: number;
  /** Share of cases with the right intent. */
  intentAccuracy: number;
  /** Share of cases where the intent and every expected field are right. */
  fullAccuracy: number;
  p50Ms: number;
  p95Ms: number;
  costUsd: number;
  failed: number;
  misses: ChatMiss[];
}

const pct = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))]! : 0);

/** Runs every case through the chat step one at a time, as the bot does; `log` is the core's call log. */
export async function runChatEval(core: Core, cached: string, cases: readonly ChatCase[], log: CallLogEntry[]): Promise<ChatReport> {
  const misses: ChatMiss[] = [];
  const latencies: number[] = [];
  let intentOk = 0, fullOk = 0, failed = 0;
  for (const c of cases) {
    let out: Intent;
    try {
      const r = await core.call("chat", chatRequest(cached, c.message, CHAT_TODAY, c.context));
      out = r.output;
      latencies.push(r.latencyMs);
    } catch (error) {
      failed += 1;
      misses.push({ message: c.message, field: "call", expected: c.expect.intent, got: error instanceof Error ? error.message : String(error) });
      continue;
    }
    const wrong = Object.entries(c.expect).filter(([k, v]) => out[k as keyof Intent] !== v);
    for (const [field, expected] of wrong) misses.push({ message: c.message, field, expected, got: out[field as keyof Intent] });
    if (out.intent === c.expect.intent) intentOk += 1;
    if (wrong.length === 0) fullOk += 1;
  }
  const n = cases.length || 1;
  return {
    cases: cases.length, intentAccuracy: intentOk / n, fullAccuracy: fullOk / n,
    p50Ms: pct(latencies, 0.5), p95Ms: pct(latencies, 0.95), costUsd: log.reduce((s, e) => s + e.costUsd, 0), failed, misses,
  };
}

export function formatChatReport(r: ChatReport): string {
  const lines = [
    `cases ${r.cases} · intent ${(r.intentAccuracy * 100).toFixed(0)}% · all fields ${(r.fullAccuracy * 100).toFixed(0)}% · failed ${r.failed}`,
    `latency p50 ${r.p50Ms} ms · p95 ${r.p95Ms} ms · cost ${r.costUsd.toFixed(4)} USD`,
  ];
  if (r.misses.length) lines.push("misses:", ...r.misses.map((m) => `  ${m.message} → ${m.field}: expected ${JSON.stringify(m.expected)}, got ${JSON.stringify(m.got)}`));
  return lines.join("\n");
}
