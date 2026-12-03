import { CoreError, type CallRequest, type CallResult, type Provider } from "../../src/core/index.js";

export type Answer = { category: string; subcategory: string; isNewLabel?: boolean; confidence: number };
export type Brain = (merchant: string) => Answer | "skip";

/** Content-aware fake: answers each row of the user block by merchant; cheap and strong models get their own brain. */
export class BrainProvider implements Provider {
  readonly name = "fake" as const;
  readonly calls: Array<{ model: string; request: CallRequest<unknown> }> = [];
  failModel: string | null = null;
  constructor(private readonly brains: Record<string, Brain>) {}
  async complete<T>(model: string, request: CallRequest<T>): Promise<CallResult<T>> {
    this.calls.push({ model, request: request as CallRequest<unknown> });
    if (this.failModel === model) throw new CoreError("fake fatal", "fatal");
    const rows = request.user.split("\n").map((l) => JSON.parse(l) as { id: string; merchant: string });
    const out = { rows: rows.flatMap((r) => { const a = this.brains[model]!(r.merchant); return a === "skip" ? [] : [{ id: r.id, isNewLabel: false, ...a }]; }) };
    return { output: request.schema!.parse(out) as T, text: "", usage: { inputTokens: 50, outputTokens: 20, cacheReadTokens: 900, cacheWriteTokens: 0 }, provider: "fake", model, latencyMs: 1 };
  }
}

