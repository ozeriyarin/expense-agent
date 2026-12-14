// Chart geometry for the dashboard (spec v14 D6), drawn by main.ts; right to left, index 0 at the right edge.

export interface Box { width: number; height: number; pad: number }
export interface Bar { index: number; series: number; x: number; y: number; w: number; h: number; value: number }
export interface Point { index: number; x: number; y: number; value: number }

/** A round top for the axis: 1, 2 or 5 times a power of ten, at least the largest value. */
export function niceMax(values: ReadonlyArray<number | null>): number {
  const max = Math.max(0, ...values.filter((v): v is number => v !== null && Number.isFinite(v)));
  if (max <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  return ([1, 2, 5, 10].map((m) => m * p).find((v) => v >= max) ?? 10 * p);
}

/** The x center of slot `index` of `count`, right to left. */
export function slotX(index: number, count: number, box: Box): number {
  const slot = (box.width - 2 * box.pad) / Math.max(1, count);
  return box.width - box.pad - slot * (index + 0.5);
}

/** Grouped bars: `series[s][i]` is series s at slot i; null and negative values draw no bar. */
export function groupedBars(series: ReadonlyArray<ReadonlyArray<number | null>>, box: Box, top: number): Bar[] {
  const count = Math.max(0, ...series.map((s) => s.length));
  const slot = (box.width - 2 * box.pad) / Math.max(1, count);
  const w = (slot * 0.8) / Math.max(1, series.length);
  const plot = box.height - 2 * box.pad;
  const out: Bar[] = [];
  series.forEach((values, s) => values.forEach((value, index) => {
    if (value === null || !(value > 0)) return;
    const h = (Math.min(value, top) / top) * plot;
    // Series 0 sits rightmost in its slot, so the group reads right to left too.
    const x = slotX(index, count, box) + slot * 0.4 - w * (s + 1);
    out.push({ index, series: s, x, y: box.pad + plot - h, w, h, value });
  }));
  return out;
}

/** A line's points; null values break the line, so the caller gets runs of points. */
export function lineRuns(values: ReadonlyArray<number | null>, box: Box, top: number): Point[][] {
  const plot = box.height - 2 * box.pad;
  const runs: Point[][] = [];
  let run: Point[] = [];
  values.forEach((value, index) => {
    if (value === null) { if (run.length) runs.push(run); run = []; return; }
    run.push({ index, x: slotX(index, values.length, box), y: box.pad + plot - (Math.max(0, Math.min(value, top)) / top) * plot, value });
  });
  if (run.length) runs.push(run);
  return runs;
}

/** Whole shekels, Hebrew digits grouping: 12,345 ₪. */
export function shekels(n: number): string {
  return `${Math.round(n).toLocaleString("he-IL")} ₪`;
}

/** Short axis label: 12.5K. */
export function shortAmount(n: number): string {
  return n >= 1000 ? `${Math.round(n / 100) / 10}K` : String(Math.round(n));
}
