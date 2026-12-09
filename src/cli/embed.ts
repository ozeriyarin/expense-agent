// Merchant vectors (spec v10 E2). DATABASE_URL and VOYAGE_API_KEY from the env file or the environment.
//   npm run embed      embeds every owner-confirmed merchant that has no vector yet (about 0 USD: Voyage's free tier)
import { openDb } from "../db/client.js";
import { syncMerchantVectors } from "../db/merchant-vectors.js";
import { callLogger, monthSpend } from "../db/spend.js";
import { loadEvalSet } from "../eval/dataset.js";
import { embedderFromEnv } from "../providers/voyage.js";

const db = await openDb();
const embedder = embedderFromEnv(callLogger(db));
if (!embedder) { console.error("VOYAGE_API_KEY is not set (the repo's .env)."); process.exit(1); }
const month = new Date().toISOString().slice(0, 7);
const before = await monthSpend(db, month);
const rows = await loadEvalSet(db);
const r = await syncMerchantVectors(db, embedder, rows);
const count = (await db.execute("SELECT COUNT(*) AS n FROM merchant_vectors")).rows[0]?.["n"];
console.log(`${rows.length} confirmed rows: ${r.added} merchants embedded, ${r.updated} refreshed, ${String(count)} vectors in all; ${(await monthSpend(db, month) - before).toFixed(6)} USD.`);
