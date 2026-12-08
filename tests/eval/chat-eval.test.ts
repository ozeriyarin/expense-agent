import { describe, expect, it } from "vitest";
import { createCore, LADDERS, type CallLogEntry, type CallRequest, type CallResult, type Provider } from "../../src/core/index.js";
import { CATEGORIES } from "../../src/categorize/taxonomy.js";
import { CHAT_CASES } from "../../src/eval/chat-cases.js";
import { formatChatReport, runChatEval } from "../../src/eval/chat-run.js";

const blank = { rowId: null, date: null, amount: null, direction: null, description: null, method: null, category: null, subcategory: null, merchantWords: null, from: null, to: null, confidence: 0.9 };

/** Answers each case with its expected fields, except one message it gets wrong. */
class Oracle implements Provider {
  readonly name = "fake" as const;
  async complete<T>(model: string, request: CallRequest<T>): Promise<CallResult<T>> {
    const message = request.user.split("message: ")[1]!;
    const c = CHAT_CASES.find((x) => x.message === message)!;
    const out = message === "קפה 14" ? { ...blank, intent: "other" } : { ...blank, ...c.expect };
    return { output: request.schema!.parse(out) as T, text: "", usage: { inputTokens: 60, outputTokens: 40, cacheReadTokens: 2000, cacheWriteTokens: 0 }, provider: "fake", model, latencyMs: 5 };
  }
}

describe("chat-intent eval", () => {
  it("every case uses a real intent value and block name", () => {
    for (const c of CHAT_CASES) if (c.expect.category) expect(CATEGORIES).toContain(c.expect.category);
    expect(new Set(CHAT_CASES.map((c) => c.expect.intent)).size).toBe(10); // all ten intents are covered
  });

  it("scores intent and fields, and lists the misses", async () => {
    const log: CallLogEntry[] = [];
    const core = createCore({
      providers: { fake: new Oracle() }, budget: { softUsd: 1, hardUsd: 1 },
      ladders: { ...LADDERS, chat: [{ provider: "fake", model: "fake-cheap", maxRetries: 0, timeoutMs: 1000, backoffMs: 0 }] },
      log: (e) => { log.push(e); },
    });
    const r = await runChatEval(core, "reference", CHAT_CASES, log);
    expect(r.failed).toBe(0);
    expect(r.intentAccuracy).toBeCloseTo((CHAT_CASES.length - 1) / CHAT_CASES.length);
    expect(r.misses.filter((m) => m.message === "קפה 14").map((m) => m.field)).toContain("intent");
    expect(r.costUsd).toBeGreaterThan(0);
    expect(formatChatReport(r)).toMatch(/intent 97%/);
  });
});
