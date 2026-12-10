import { describe, expect, it } from "vitest";
import { formatLatency, latencyLines, percentile, repliedSamples } from "../../src/insights/latency.js";

describe("latency report (spec v11 S4)", () => {
  it("gives p50 and p95 per name", () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([], 95)).toBe(0);
    const lines = latencyLines([...Array.from({ length: 20 }, (_, i) => ({ name: "chat", ms: (i + 1) * 100 })), { name: "guard", ms: 300 }]);
    expect(lines).toEqual([{ name: "chat", count: 20, p50: 1000, p95: 1900 }, { name: "guard", count: 1, p50: 300, p95: 300 }]);
    expect(formatLatency("t", lines)).toContain("| chat | 20 | 1000 | 1900 |");
    expect(formatLatency("t", [])).toBe("t: no data");
  });

  it("reads chat.replied from cloud JSON lines and PC bot lines, and skips the rest", () => {
    const samples = repliedSamples([
      JSON.stringify({ severity: "INFO", event: "chat.replied", intent: "add_row", replyMs: 200, totalMs: 1400 }),
      `2026-12-10T08:00:00.000Z chat.replied ${JSON.stringify({ intent: "spending_query", totalMs: 2100 })}`,
      JSON.stringify({ event: "chat.parsed", ms: 900 }),
      "chat.replied not json",
    ]);
    expect(samples).toEqual([{ name: "chat answer (add_row)", ms: 1400 }, { name: "chat answer (spending_query)", ms: 2100 }]);
  });
});
