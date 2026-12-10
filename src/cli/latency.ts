// Speed report (spec v11 S4). No API call.
//   npm run latency                       model calls per step from call_log, last 7 and 30 days
//   npm run latency -- --logs <file>      also whole chat answers from saved bot logs, e.g. from the cloud:
//     gcloud logging read 'jsonPayload.event="chat.replied"' --freshness 30d --format json > replied.json
import { readFileSync } from "node:fs";
import { openDb } from "../db/client.js";
import { formatLatency, latencyLines, repliedSamples } from "../insights/latency.js";

const db = await openDb();
const args = process.argv.slice(2);
for (const days of [7, 30]) {
  const r = await db.execute({ sql: "SELECT step, model, latency_ms FROM call_log WHERE at >= datetime('now', ?)", args: [`-${days} days`] });
  console.log(formatLatency(`\nModel calls, last ${days} days`, latencyLines(r.rows.map((x) => ({ name: `${String(x["step"])} · ${String(x["model"])}`, ms: Number(x["latency_ms"]) })))));
}
const flag = args.indexOf("--logs");
if (flag >= 0 && args[flag + 1]) {
  const text = readFileSync(args[flag + 1]!, "utf8");
  // gcloud's JSON is one array of entries; the PC bot's console log is one event per line.
  let lines: string[];
  try {
    lines = (JSON.parse(text) as Array<{ jsonPayload?: unknown }>).map((e) => JSON.stringify(e.jsonPayload ?? {}));
  } catch {
    lines = text.split(/\r?\n/);
  }
  console.log(formatLatency("\nWhole chat answers (message to reply, target 1500 ms)", latencyLines(repliedSamples(lines))));
}
