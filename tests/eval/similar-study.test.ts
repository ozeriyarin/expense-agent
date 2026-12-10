import { describe, expect, it } from "vitest";
import type { Neighbour } from "../../src/db/merchant-vectors.js";
import type { TruthRow } from "../../src/eval/truth.js";
import { safeHigh, studyCases, thresholdTable } from "../../src/eval/similar-study.js";

const row = (month: string, merchant: string, subcategory: string): TruthRow =>
  ({ month, date: `${month}-03`, merchant, amount: 10, kind: "card", source: "test", category: "x", subcategory });
const n = (merchant: string, subcategory: string, similarity: number, labels = 1): Neighbour =>
  ({ merchant, name: merchant, category: "x", subcategory, labels, similarity });

describe("similar-merchant study (spec v10 E4)", () => {
  it("asks only one-month merchants, leaving that month's other one-month merchants out", async () => {
    const asked: Array<[string, string[]]> = [];
    const cases = await studyCases(
      [row("2026-05", "Repeat", "a"), row("2026-06", "Repeat", "a"), row("2026-05", "New A", "a"), row("2026-05", "New A", "a"), row("2026-06", "New B", "b")],
      async (q, _d, except) => { asked.push([q.merchant, [...except].sort()]); return []; },
    );
    expect(asked).toEqual([["newa", ["newa"]], ["newb", ["newb"]]]);
    expect(cases.map((c) => [c.month, c.rows])).toEqual([["2026-05", 2], ["2026-06", 1]]);
  });

  it("counts filings, wrong ones and hints per threshold, and picks the lowest safe one", () => {
    const q = (sub: string) => ({ merchant: "q", direction: "out" as const, name: "q", category: "x", subcategory: sub, labels: 1, rows: 1 });
    const cases = [
      { month: "m", query: q("a"), rows: 3, neighbours: [n("p", "a", 0.97)] },
      { month: "m", query: q("a"), rows: 1, neighbours: [n("p", "b", 0.9), n("r", "a", 0.8)] }, // wrong, but a hint hit
      { month: "m", query: q("a"), rows: 1, neighbours: [n("p", "a", 0.95, 2)] }, // several labels: hint only
    ];
    const table = thresholdTable(cases, [0.85, 0.92, 0.96]);
    expect(table.map((l) => [l.threshold, l.filed, l.filedRows, l.wrong, l.hinted, l.hintHit])).toEqual([
      [0.85, 2, 4, 1, 3, 3], [0.92, 1, 3, 0, 2, 2], [0.96, 1, 3, 0, 1, 1],
    ]);
    expect(safeHigh(table)).toBe(0.92);
    expect(safeHigh([{ ...table[2]!, wrong: 1 }])).toBeUndefined();
  });
});
