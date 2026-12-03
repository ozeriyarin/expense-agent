// Usage: npm run rules -- seed   (once: copies the private merchant-map CSV into the rules table)
//        npm run rules            (lists the active rules count by author)
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openDb } from "../db/client.js";
import { seedRules } from "../db/rules.js";
import { need } from "./context.js";

const db = await openDb();
if (process.argv[2] === "seed") {
  const n = await seedRules(db, readFileSync(join(need("EXPENSE_DATA_DIR"), "seed", "merchant-map.csv"), "utf8"));
  console.log(`seeded ${n} rules from the merchant map`);
}
const r = await db.execute("SELECT created_by, COUNT(*) AS n FROM rules WHERE active = 1 GROUP BY created_by ORDER BY created_by");
console.log(r.rows.map((row) => `${row["created_by"]}: ${row["n"]}`).join("\n") || "no rules yet");
