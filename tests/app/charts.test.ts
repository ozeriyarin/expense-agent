import { describe, expect, it } from "vitest";
import { groupedBars, lineRuns, niceMax, shortAmount, slotX } from "../../web/charts.js";

const box = { width: 120, height: 60, pad: 10 };

describe("dashboard chart geometry (spec v14 D6)", () => {
  it("rounds the axis top up to 1, 2 or 5 times a power of ten", () => {
    expect([niceMax([]), niceMax([null, 0]), niceMax([7]), niceMax([130]), niceMax([4200, null]), niceMax([10000])]).toEqual([1, 1, 10, 200, 5000, 10000]);
  });

  it("puts slot 0 at the left edge (left to right)", () => {
    expect(slotX(0, 2, box)).toBe(35);
    expect(slotX(1, 2, box)).toBe(85);
  });

  it("puts series 0 leftmost in its slot", () => {
    const [a, b] = groupedBars([[10], [10]], box, 10);
    expect(a!.x).toBeLessThan(b!.x);
    expect(a!.x).toBeGreaterThanOrEqual(box.pad);
  });

  it("draws no bar for null, zero or negative values and scales the rest to the top", () => {
    const bars = groupedBars([[50, null, -5], [100, 0, 25]], box, 100);
    expect(bars.map((b) => [b.series, b.index, b.h])).toEqual([[0, 0, 20], [1, 0, 40], [1, 2, 10]]);
    for (const b of bars) expect(b.y + b.h).toBe(50);
  });

  it("breaks a line at missing months", () => {
    const runs = lineRuns([10, null, 20, 30], box, 40);
    expect(runs.map((r) => r.map((p) => p.index))).toEqual([[0], [2, 3]]);
    expect(runs[1]![1]!.y).toBe(20);
  });

  it("writes short axis amounts", () => {
    expect([shortAmount(950), shortAmount(12_340)]).toEqual(["950", "12.3K"]);
  });
});
