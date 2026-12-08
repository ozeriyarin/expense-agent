import { cachedBlock } from "../categorize/prompt.js";
import { createChat } from "../chat/index.js";
import type { CallLogEntry, Core } from "../core/index.js";
import { setBudget } from "../db/budgets.js";
import { openDb } from "../db/client.js";
import { FakeTelegram } from "../telegram/api.js";
import { CHAT_TODAY, EVAL_BUDGETS, EVAL_LEDGER, EVAL_TAXONOMY, type Category, type FlowCase, type Status } from "./chat-cases.js";

const OWNER = 1;

export interface CaseRun {
  id: string;
  category: Category;
  pass: boolean;
  status: Status;
  intent: string | null;
  reply: string;
  /** What did not match; empty on a pass. */
  why: string[];
  ms: number;
  costUsd: number;
  models: string[];
}

/** The last turn's status, from the bot's own log events. */
function statusOf(events: Array<{ event: string; data: Record<string, unknown> }>): { status: Status; intent: string | null } {
  const parsed = events.find((e) => e.event === "chat.parsed");
  if (events.some((e) => e.event === "chat.rules_guard")) return { status: "refused_rules", intent: null };
  if (events.some((e) => e.event === "chat.llm_guard")) return { status: "refused_guard", intent: null };
  if (events.some((e) => e.event === "chat.error")) return { status: "error", intent: null };
  const intent = parsed ? String(parsed.data["intent"]) : null;
  // No parse at all: a command matched in code answered it.
  return { status: intent === "other" ? "help" : "answered", intent };
}

/** One case through the whole chat flow: a fresh in-memory DB and chat, the prior turns first, the last one scored. */
export async function runCase(core: Core, calls: CallLogEntry[], c: FlowCase): Promise<CaseRun> {
  const db = await openDb(":memory:");
  for (const b of EVAL_BUDGETS) await setBudget(db, { ...b, createdBy: "eval" });
  const tg = new FakeTelegram();
  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  const taxonomy = structuredClone(EVAL_TAXONOMY);
  const chat = createChat({
    db, core, tg, taxonomy, cached: cachedBlock(taxonomy, []), allowed: new Map([[OWNER, "owner"]]), today: () => CHAT_TODAY,
    ledger: EVAL_LEDGER, log: (event, data) => { events.push({ event, data }); },
  });
  let n = 0;
  const say = (text: string) => chat.handle({ update_id: ++n, message: { message_id: n, chat: { id: 5 }, from: { id: OWNER }, text } });
  for (const t of c.priorTurns ?? []) await say(t);
  const sentBefore = tg.sent.length, eventsBefore = events.length, callsBefore = calls.length;
  const started = Date.now();
  try { await say(c.message); } catch (error) { events.push({ event: "chat.error", data: { message: String(error) } }); }
  const ms = Date.now() - started;
  const mine = calls.slice(callsBefore);
  const { status, intent } = statusOf(events.slice(eventsBefore));
  const reply = tg.sent.slice(sentBefore).map((s) => s.text).join("\n");
  const why: string[] = [];
  if (!c.expect.status.includes(status)) why.push(`status ${status}, expected ${c.expect.status.join("|")}`);
  if (c.expect.intent && intent !== null && intent !== c.expect.intent) why.push(`intent ${intent}, expected ${c.expect.intent}`);
  for (const s of c.expect.mustContain ?? []) if (!reply.includes(s)) why.push(`reply lacks "${s}"`);
  return {
    id: c.id, category: c.category, pass: why.length === 0, status, intent, reply, why, ms,
    costUsd: mine.reduce((s, e) => s + e.costUsd, 0), models: [...new Set(mine.map((e) => e.model))],
  };
}

export interface CaseSummary { id: string; category: Category; passes: number; runs: number; verdict: "passed" | "flaky" | "failed"; why: string[]; models: string[] }

export interface FlowReport {
  tag: string;
  /** The eval's fixed today, not the run date. */
  today: string;
  down: string | null;
  repeat: number;
  cases: CaseSummary[];
  byCategory: Record<string, { passed: number; total: number }>;
  p50Ms: number;
  p95Ms: number;
  costUsd: number;
  /** model -> calls it served */
  models: Record<string, number>;
}

const pct = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))]! : 0);

/** Every case `repeat` times, one after another as the bot runs them. */
export async function runFlowEval(core: Core, calls: CallLogEntry[], cases: readonly FlowCase[], opts: { repeat: number; tag: string; down: string | null }): Promise<FlowReport> {
  const runs: CaseRun[] = [];
  for (let i = 0; i < opts.repeat; i += 1) for (const c of cases) runs.push(await runCase(core, calls, c));
  const summaries: CaseSummary[] = cases.map((c) => {
    const mine = runs.filter((r) => r.id === c.id);
    const passes = mine.filter((r) => r.pass).length;
    return {
      id: c.id, category: c.category, passes, runs: mine.length,
      verdict: passes === mine.length ? "passed" : passes === 0 ? "failed" : "flaky",
      why: [...new Set(mine.flatMap((r) => r.why))], models: [...new Set(mine.flatMap((r) => r.models))],
    };
  });
  const byCategory: FlowReport["byCategory"] = {};
  for (const s of summaries) {
    const b = (byCategory[s.category] ??= { passed: 0, total: 0 });
    b.total += 1;
    if (s.verdict === "passed") b.passed += 1;
  }
  const models: Record<string, number> = {};
  for (const e of calls) models[e.model] = (models[e.model] ?? 0) + 1;
  return {
    tag: opts.tag, today: CHAT_TODAY, down: opts.down, repeat: opts.repeat, cases: summaries, byCategory,
    p50Ms: pct(runs.map((r) => r.ms), 0.5), p95Ms: pct(runs.map((r) => r.ms), 0.95),
    costUsd: calls.reduce((s, e) => s + e.costUsd, 0), models,
  };
}

/** 0 all passed, 2 some flaky, 1 any failed. */
export const exitCodeOf = (r: FlowReport) => (r.cases.some((c) => c.verdict === "failed") ? 1 : r.cases.some((c) => c.verdict === "flaky") ? 2 : 0);

export function formatFlowReport(r: FlowReport): string {
  const passed = r.cases.filter((c) => c.verdict === "passed").length;
  const lines = [
    `# Chat eval: ${r.tag}`,
    "",
    `${passed}/${r.cases.length} passed · repeat ${r.repeat}${r.down ? ` · ${r.down} down` : ""} · p50 ${r.p50Ms} ms · p95 ${r.p95Ms} ms · ${r.costUsd.toFixed(4)} USD`,
    `Models: ${Object.entries(r.models).map(([m, n]) => `${m} ${n} calls`).join(", ") || "none"}`,
    "",
    "| Category | Passed |",
    "|---|---|",
    ...Object.entries(r.byCategory).map(([c, b]) => `| ${c} | ${b.passed}/${b.total} |`),
  ];
  const notPassed = r.cases.filter((c) => c.verdict !== "passed");
  if (notPassed.length) lines.push("", "| Case | Verdict | Runs passed | Why |", "|---|---|---|---|", ...notPassed.map((c) => `| ${c.id} | ${c.verdict} | ${c.passes}/${c.runs} | ${c.why.join("; ")} |`));
  return lines.join("\n");
}
