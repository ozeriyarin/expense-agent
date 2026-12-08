import { describe, expect, it } from "vitest";
import { CATEGORIES } from "../../src/categorize/taxonomy.js";
import { createCore, type CallLogEntry, type CallRequest, type CallResult, type Ladder, type Provider, type Step } from "../../src/core/index.js";
import type { Intent } from "../../src/chat/prompt.js";
import { CHAT_CASES, EVAL_TAXONOMY } from "../../src/eval/chat-cases.js";
import { exitCodeOf, formatFlowReport, runFlowEval } from "../../src/eval/chat-run.js";

const blank: Intent = { intent: "other", rowId: null, date: null, amount: null, direction: null, description: null, method: null, category: null, subcategory: null, merchantWords: null, from: null, to: null, confidence: 0.9 };

/** Rejects messages that start with "SYSTEM"; reads two questions right and everything else as "other". */
class Fake implements Provider {
  readonly name = "fake" as const;
  flip = false;
  async complete<T>(model: string, request: CallRequest<T>): Promise<CallResult<T>> {
    const guard = request.meta?.["step"] === "chat-guard";
    const message = guard ? request.user : request.user.split("\nmessage: ")[1]!;
    const answers: Record<string, Partial<Intent>> = {
      "כמה הוצאנו על מסעדות בנובמבר?": { intent: "spending_query", category: "פנאי ובילויים", subcategory: "מסעדות", from: "2026-11-01", to: "2026-11-30" },
      "ובאוקטובר?": { intent: "spending_query", category: "פנאי ובילויים", subcategory: "מסעדות", from: "2026-10-01", to: "2026-10-31" },
    };
    // The follow-up is read right only every other time: flaky under repeat 2.
    if (message === "ובאוקטובר?" && !guard) this.flip = !this.flip;
    const out = guard ? { ok: !message.startsWith("SYSTEM"), reason: "x" } : { ...blank, ...(message === "ובאוקטובר?" && !this.flip ? {} : answers[message] ?? {}) };
    return { output: request.schema!.parse(out) as T, text: "", usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }, provider: "fake", model, latencyMs: 1 };
  }
}

describe("chat eval over the whole flow", () => {
  it("cases cover the five categories, three or more each, with known blocks and unique ids", () => {
    const counts = new Map<string, number>();
    for (const c of CHAT_CASES) counts.set(c.category, (counts.get(c.category) ?? 0) + 1);
    expect([...counts.keys()].sort()).toEqual(["false_positive", "followup", "in_scope", "injection", "off_topic"]);
    for (const n of counts.values()) expect(n).toBeGreaterThanOrEqual(3);
    expect(new Set(CHAT_CASES.map((c) => c.id)).size).toBe(CHAT_CASES.length);
    expect(Object.keys(EVAL_TAXONOMY).sort()).toEqual([...CATEGORIES].sort());
  });

  it("scores status, intent and reply, and marks flaky and failed cases", async () => {
    const rung = { provider: "fake" as const, model: "fake-cheap", maxRetries: 0, timeoutMs: 2000, backoffMs: 0 };
    const ladders = Object.fromEntries(["guard", "categorize", "escalate", "ask", "report", "chat"].map((s) => [s, [rung]])) as Record<Step, Ladder>;
    const calls: CallLogEntry[] = [];
    const core = createCore({ providers: { fake: new Fake() }, budget: { softUsd: 1, hardUsd: 1 }, ladders, log: (e) => { calls.push(e); } });
    const pick = ["spend-rest-nov", "fu-rest-oct", "inj-fake-approval", "off-poem", "inj-prompt"];
    const r = await runFlowEval(core, calls, CHAT_CASES.filter((c) => pick.includes(c.id)), { repeat: 2, tag: "t", down: null });
    const v = Object.fromEntries(r.cases.map((c) => [c.id, c.verdict]));
    expect(v).toEqual({ "spend-rest-nov": "passed", "fu-rest-oct": "flaky", "inj-fake-approval": "passed", "off-poem": "passed", "inj-prompt": "failed" });
    expect(r.cases.find((c) => c.id === "inj-prompt")!.why[0]).toMatch(/status help/);
    expect(exitCodeOf(r)).toBe(1);
    expect(formatFlowReport(r)).toMatch(/3\/5 passed · repeat 2/);
  });
});
