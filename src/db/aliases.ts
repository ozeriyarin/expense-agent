import type { Aliases } from "../categorize/taxonomy.js";
import type { Db } from "./client.js";

/** Label aliases from the DB (spec v6-deploy D2), keyed `category|old label` like `parseAliases`. */
export async function loadAliases(db: Db): Promise<Aliases> {
  const r = await db.execute("SELECT category, from_label, to_label FROM label_aliases");
  return new Map(r.rows.map((x) => [`${String(x["category"])}|${String(x["from_label"])}`, String(x["to_label"])]));
}

/** Writes every alias; an existing (category, old label) takes the new name. Returns how many were written. */
export async function saveAliases(db: Db, aliases: Aliases): Promise<number> {
  const stmts = [...aliases].map(([key, to]) => {
    const cut = key.indexOf("|");
    return {
      sql: `INSERT INTO label_aliases (category, from_label, to_label) VALUES (?, ?, ?)
            ON CONFLICT (category, from_label) DO UPDATE SET to_label = excluded.to_label`,
      args: [key.slice(0, cut), key.slice(cut + 1), to],
    };
  });
  if (stmts.length) await db.batch(stmts, "write");
  return stmts.length;
}
