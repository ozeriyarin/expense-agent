import { describe, expect, it } from "vitest";
import type { CallLogEntry } from "../../src/core/hooks.js";
import { cosine, VoyageEmbedder } from "../../src/providers/voyage.js";

const KEY = "test-key-not-real";

function fakeFetch(status = 200) {
  const bodies: Array<{ input: string[]; model: string; input_type: string }> = [];
  const fn = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { input: string[]; model: string; input_type: string };
    bodies.push(body);
    if (status !== 200) return new Response(JSON.stringify({ detail: "bad" }), { status });
    // Answer out of order to prove the vectors come back in input order.
    const data = body.input.map((t, index) => ({ embedding: [t.length, index], index })).reverse();
    return new Response(JSON.stringify({ data, usage: { total_tokens: body.input.length * 5 } }), { status: 200 });
  }) as unknown as typeof fetch;
  return { fn, bodies };
}

describe("voyage embedder (spec v10 E1)", () => {
  it("sends the names in batches, keeps their order and logs tokens and cost", async () => {
    const { fn, bodies } = fakeFetch();
    const logged: CallLogEntry[] = [];
    const v = new VoyageEmbedder(KEY, (e) => { logged.push(e); }, fn, "voyage-4-lite");
    const names = Array.from({ length: 130 }, (_, i) => `merchant ${i}`);
    const vectors = await v.embed(names, "embed");
    expect(vectors).toHaveLength(130);
    expect(vectors[0]).toEqual([10, 0]);
    expect(vectors[129]).toEqual([12, 1]);
    expect(bodies.map((b) => b.input.length)).toEqual([128, 2]);
    expect(bodies[0]!.model).toBe("voyage-4-lite");
    expect(logged.map((e) => [e.provider, e.step, e.usage.inputTokens])).toEqual([["voyage", "embed", 640], ["voyage", "embed", 10]]);
    expect(logged[0]!.costUsd).toBeCloseTo(640 * 0.02 / 1e6, 12);
  });

  it("throws on a failed call without showing the key", async () => {
    const v = new VoyageEmbedder(KEY, undefined, fakeFetch(429).fn);
    await expect(v.embed(["x"], "embed")).rejects.toThrow(/^voyage: 429 bad$/);
    const broken = (async () => { throw new Error(`refused for ${KEY}`); }) as unknown as typeof fetch;
    await expect(new VoyageEmbedder(KEY, undefined, broken).embed(["x"], "embed")).rejects.toThrow("refused for <key>");
    expect(() => new VoyageEmbedder("")).toThrow(/missing VOYAGE_API_KEY/);
  });

  it("measures cosine similarity", () => {
    expect(cosine([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosine([0, 0], [1, 1])).toBe(0);
  });
});
