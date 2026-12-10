import { describe, expect, it } from "vitest";
import { openDb } from "../../src/db/client.js";
import { hintKey, merchantKeys, nearestMerchants, similarHints, syncMerchantVectors } from "../../src/db/merchant-vectors.js";
import type { TruthRow } from "../../src/eval/truth.js";
import type { Embedder } from "../../src/providers/voyage.js";

const row = (merchant: string, category: string, subcategory: string, amount = 10): TruthRow =>
  ({ month: "2026-05", date: "2026-05-02", merchant, amount, kind: "card", source: "test", category, subcategory });

/** Names that share a first word point the same way; the rest of the vector is a small per-name offset. */
function fakeEmbedder(): Embedder & { calls: string[][] } {
  const calls: string[][] = [];
  const axis = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 1000, 7);
  return {
    model: "fake",
    calls,
    async embed(texts) {
      calls.push([...texts]);
      return texts.map((t) => {
        const v = new Array<number>(1024).fill(0);
        v[axis(t.split(" ")[0]!)] = 1;
        v[1000 + (axis(t) % 24)] = 0.2;
        return v;
      });
    },
  };
}

describe("merchant vectors (spec v10 E2)", () => {
  it("groups by merchant and direction, keeping the most used label", () => {
    const keys = merchantKeys([
      row("Shop A", "מזון", "סופר"), row("shopa", "מזון", "סופר"), row("Shop A", "פנאי", "בתי קפה"),
      row("Shop A", "הכנסות", "החזרים"),
    ]);
    expect(keys.map((k) => [k.merchant, k.direction, k.subcategory, k.labels, k.rows])).toEqual([
      ["shopa", "out", "סופר", 2, 3], ["shopa", "in", "החזרים", 1, 1],
    ]);
  });

  it("embeds only new merchants and finds the nearest of the same direction", async () => {
    const db = await openDb(":memory:");
    const e = fakeEmbedder();
    const first = await syncMerchantVectors(db, e, [row("Super One 12", "מזון", "סופר"), row("Cafe Two", "פנאי", "בתי קפה"), row("Super One 12", "הכנסות", "החזרים")]);
    expect(first).toEqual({ added: 3, updated: 0 });
    const again = await syncMerchantVectors(db, e, [row("Super One 12", "מזון", "סופר"), row("Fuel Three", "רכב", "דלק")]);
    expect(again).toEqual({ added: 1, updated: 1 });
    expect(e.calls).toEqual([["Super One 12", "Cafe Two", "Super One 12"], ["Fuel Three"]]);

    const [q] = await e.embed(["Super One 99"]);
    const near = await nearestMerchants(db, q!, "out", 2);
    expect(near[0]).toMatchObject({ merchant: "superone12", subcategory: "סופר" });
    expect(near[0]!.similarity).toBeGreaterThan(0.9);
    expect(near[0]!.similarity).toBeGreaterThan(near[1]!.similarity);
    expect((await nearestMerchants(db, q!, "in", 3)).map((n) => n.subcategory)).toEqual(["החזרים"]);
    // An income merchant far from the query still comes back for "in": the search never runs out on the other direction.
    const [far] = await e.embed(["Cafe Two"]);
    expect((await nearestMerchants(db, far!, "in", 1)).map((n) => n.subcategory)).toEqual(["החזרים"]);
    expect((await nearestMerchants(db, q!, "out", 3, new Set(["superone12"]))).map((n) => n.merchant)).not.toContain("superone12");

    // Hints: close ones only, the merchant itself never, and nothing when only far ones exist.
    const hints = await similarHints(db, e, [{ merchant: "Super One 99", direction: "out" }, { merchant: "Super One 12", direction: "out" }, { merchant: "Zzz", direction: "out" }]);
    expect([...hints.entries()]).toEqual([[hintKey("Super One 99", "out"), ["Super One 12 -> מזון / סופר"]]]);
    expect(await similarHints(db, e, [{ merchant: "Super One 99", direction: "out" }], { except: new Set(["superone12"]) })).toEqual(new Map());
  });
});
