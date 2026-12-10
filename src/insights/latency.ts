/** Speed report (spec v11 S4): model calls from call_log, whole chat answers from the bot's `chat.replied` lines. */
export interface LatencyLine { name: string; count: number; p50: number; p95: number }

export function percentile(values: readonly number[], p: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
}

export function latencyLines(samples: ReadonlyArray<{ name: string; ms: number }>): LatencyLine[] {
  const by = new Map<string, number[]>();
  for (const s of samples) by.set(s.name, [...(by.get(s.name) ?? []), s.ms]);
  return [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, ms]) => ({ name, count: ms.length, p50: percentile(ms, 50), p95: percentile(ms, 95) }));
}

/**
 * Whole chat answers from log lines: the cloud's JSON lines ({"event":"chat.replied","totalMs":…}) and the PC bot's
 * "<time> chat.replied {json}" lines. Other lines are skipped.
 */
export function repliedSamples(lines: readonly string[]): Array<{ name: string; ms: number }> {
  const out: Array<{ name: string; ms: number }> = [];
  for (const line of lines) {
    if (!line.includes("chat.replied")) continue;
    const json = line.slice(line.indexOf("{"));
    try {
      const d = JSON.parse(json) as { intent?: string; totalMs?: number };
      if (typeof d.totalMs === "number") out.push({ name: `chat answer (${d.intent ?? "?"})`, ms: d.totalMs });
    } catch { /* not a JSON line */ }
  }
  return out;
}

export function formatLatency(title: string, lines: readonly LatencyLine[]): string {
  if (!lines.length) return `${title}: no data`;
  return [`${title}`, "| what | count | p50 ms | p95 ms |", "|---|---|---|---|", ...lines.map((l) => `| ${l.name} | ${l.count} | ${l.p50} | ${l.p95} |`)].join("\n");
}
