// Usage: npm run migrate:data   (EXPENSE_DATA_DIR and DATABASE_URL from the env file or the environment)
// Copies the eval set (eval/*.jsonl, eval/archive/*.jsonl) and the label aliases (seed/label-aliases.csv) into the DB
// (spec v6-deploy D2). Safe to run again: a month is replaced, an alias is overwritten. The files are left as they are.
import { join } from "node:path";
import { openDb } from "../db/client.js";
import { saveAliases } from "../db/aliases.js";
import { migrateEvalFiles } from "../eval/dataset.js";
import { need, readAliasFile } from "./context.js";

const dataDir = need("EXPENSE_DATA_DIR");
const db = await openDb();
const months = await migrateEvalFiles(db, join(dataDir, "eval"));
const aliases = await saveAliases(db, readAliasFile(dataDir));
const live = months.filter((m) => !m.archived);
console.log(`eval: ${live.length} live months (${live.reduce((s, m) => s + m.rows, 0)} rows), ${months.length - live.length} archived`);
console.log(`aliases: ${aliases}`);
