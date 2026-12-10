// Threshold study for merchant vectors (spec v10 E4); no API call, reads the vectors `npm run embed` stored.
//   npm run study:similar     counts per threshold to evals/results/<date>-v10-similar-study.md (no merchant names);
//                             the near and wrong pairs with names go to eval-private/ (git-ignored)
import { mkdirSync, writeFileSync } from "node:fs";
import { openDb } from "../db/client.js";
import { nearestMerchants } from "../db/merchant-vectors.js";
import { loadEvalSet } from "../eval/dataset.js";
import { safeHigh, studyCases, thresholdTable } from "../eval/similar-study.js";

const db = await openDb();
const rows = await loadEvalSet(db);
const cases = await studyCases(rows, async (q, direction, except) => {
  const r = await db.execute({ sql: "SELECT vector_extract(vec) AS v FROM merchant_vectors WHERE merchant = ? AND direction = ?", args: [q.merchant, direction] });
  const v = r.rows[0]?.["v"];
  if (v === undefined) return [];
  return nearestMerchants(db, JSON.parse(String(v)) as number[], direction, 3, except);
});
const thresholds = Array.from({ length: 31 }, (_, i) => Math.round((0.7 + i * 0.01) * 100) / 100);
const table = thresholdTable(cases, thresholds);
const high = safeHigh(table);
const months = [...new Set(rows.map((r) => r.month))].sort();
const date = new Date().toISOString().slice(0, 10);

const report = [
  `# v10 similar-merchant study, ${date}`,
  "",
  `Leave one month out over ${months.length} approved months (${months[0]} to ${months.at(-1)}), ${rows.length} rows.`,
  `${cases.length} merchants appear in one month only (the exact lookup cannot file them; ${cases.reduce((s, c) => s + c.rows, 0)} rows).`,
  "Filed = nearest merchant at or above the threshold and that merchant always had one label. Hint hit = the owner's label is among the 3 nearest.",
  "",
  "| threshold | filed merchants | filed rows | wrong merchants | wrong rows | at or above | hint hit |",
  "|---|---|---|---|---|---|---|",
  ...table.map((l) => `| ${l.threshold.toFixed(2)} | ${l.filed} | ${l.filedRows} | ${l.wrong} | ${l.wrongRows} | ${l.hinted} | ${l.hintHit} |`),
  "",
  `Lowest threshold with no wrong filing at or above it: ${high === undefined ? "none in 0.70-1.00" : high.toFixed(2)}.`,
].join("\n");
mkdirSync("evals/results", { recursive: true });
writeFileSync(`evals/results/${date}-v10-similar-study.md`, report + "\n");

const pairs = cases
  .filter((c) => c.neighbours[0] && c.neighbours[0].similarity >= 0.8)
  .sort((a, b) => b.neighbours[0]!.similarity - a.neighbours[0]!.similarity)
  .map((c) => {
    const n = c.neighbours[0]!;
    const ok = n.category === c.query.category && n.subcategory === c.query.subcategory;
    return `| ${n.similarity.toFixed(3)} | ${ok ? "✓" : "✗"}${n.labels > 1 ? " (several labels)" : ""} | ${c.query.name} | ${c.query.subcategory} | ${n.name} | ${n.subcategory} |`;
  });
mkdirSync("eval-private", { recursive: true });
writeFileSync(`eval-private/${date}-v10-similar-pairs.md`, ["| similarity | same label | new merchant | owner's label | nearest known | its label |", "|---|---|---|---|---|---|", ...pairs].join("\n") + "\n");
console.log(report);
console.log(`\npairs with names: eval-private/${date}-v10-similar-pairs.md (${pairs.length})`);
