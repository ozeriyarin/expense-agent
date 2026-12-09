import type { CallLogEntry } from "../core/hooks.js";

/** Merchant embeddings (spec v10 E1). Plain fetch, so no vendor SDK; the key comes from VOYAGE_API_KEY. */
export const VOYAGE_MODEL = process.env["VOYAGE_MODEL"] ?? "voyage-4-lite";
/** USD per million input tokens (checked 2026-12-09; the first 200M tokens per account are free). */
export const VOYAGE_USD_PER_MTOK = 0.02;
const URL = "https://api.voyageai.com/v1/embeddings";
/** Fixed so the vectors fit the F32_BLOB(1024) column (src/db/schema.ts). */
export const VOYAGE_DIMS = 1024;
/** The API takes up to 1,000 inputs a request; smaller batches keep one failure small. */
const BATCH = 128;

export interface Embedder {
  readonly model: string;
  /** One vector per text, in order. Throws on a failed call; callers fall back to the model. */
  embed(texts: readonly string[], step: string): Promise<number[][]>;
}

interface VoyageResponse { data?: Array<{ embedding: number[]; index: number }>; usage?: { total_tokens?: number }; detail?: string }

export class VoyageEmbedder implements Embedder {
  readonly model: string;
  constructor(
    private readonly key: string,
    private readonly log?: (entry: CallLogEntry) => void | Promise<void>,
    private readonly fetchFn: typeof fetch = fetch,
    model = VOYAGE_MODEL,
  ) {
    if (!key) throw new Error("voyage: missing VOYAGE_API_KEY");
    this.model = model;
  }

  async embed(texts: readonly string[], step: string): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH) out.push(...(await this.batch(texts.slice(i, i + BATCH), step)));
    return out;
  }

  private async batch(input: readonly string[], step: string): Promise<number[][]> {
    const started = Date.now();
    let res: Response;
    try {
      res = await this.fetchFn(URL, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.key}` },
        body: JSON.stringify({ input, model: this.model, input_type: "document", output_dimension: VOYAGE_DIMS }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      throw new Error(`voyage: ${(error instanceof Error ? error.message : String(error)).split(this.key).join("<key>")}`);
    }
    const json = (await res.json().catch(() => ({}))) as VoyageResponse;
    if (!res.ok || !json.data) throw new Error(`voyage: ${res.status} ${json.detail ?? ""}`.trim());
    const tokens = json.usage?.total_tokens ?? 0;
    await this.log?.({
      step, provider: "voyage", model: this.model, attempt: 1,
      usage: { inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      costUsd: (tokens / 1_000_000) * VOYAGE_USD_PER_MTOK, latencyMs: Date.now() - started, spentUsd: 0, meta: { inputs: input.length },
    });
    const vectors = [...json.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
    if (vectors.length !== input.length) throw new Error(`voyage: ${vectors.length} vectors for ${input.length} inputs`);
    return vectors;
  }
}

/** The embedder when VOYAGE_API_KEY is set; without it month runs work as before (spec v10 E1). */
export function embedderFromEnv(log?: (entry: CallLogEntry) => void | Promise<void>): Embedder | undefined {
  const key = process.env["VOYAGE_API_KEY"];
  return key ? new VoyageEmbedder(key, log) : undefined;
}

/** Cosine similarity of two vectors of one length. */
export function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i]! * b[i]!; na += a[i]! * a[i]!; nb += b[i]! * b[i]!; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
