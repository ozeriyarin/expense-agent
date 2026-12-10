import type { Db } from "./client.js";
import { normLabel } from "../export/month-sheet.js";
import { INCOME } from "../chat/ledger.js";
import type { TruthRow } from "../eval/truth.js";
import type { Embedder } from "../providers/voyage.js";

/** Merchant vectors in Turso (spec v10 E2): one per owner-confirmed merchant and direction. */
export type Direction = "in" | "out";

export interface MerchantKey {
  merchant: string;
  direction: Direction;
  /** The spelling sent to the embedder (the first one seen). */
  name: string;
  /** The most used label; with labels > 1 it is only a hint. */
  category: string;
  subcategory: string;
  labels: number;
  rows: number;
}

export interface Neighbour {
  merchant: string;
  name: string;
  category: string;
  subcategory: string;
  labels: number;
  similarity: number;
}

export const directionOf = (category: string): Direction => (category === INCOME ? "in" : "out");

/** The owner-confirmed rows grouped by merchant and direction. */
export function merchantKeys(rows: readonly TruthRow[]): MerchantKey[] {
  const groups = new Map<string, TruthRow[]>();
  for (const r of rows) {
    const k = `${normLabel(r.merchant)}\u0000${directionOf(r.category)}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.entries()].map(([k, group]) => {
    const [merchant, direction] = k.split("\u0000") as [string, Direction];
    const counts = new Map<string, number>();
    for (const r of group) counts.set(`${r.category}|${r.subcategory}`, (counts.get(`${r.category}|${r.subcategory}`) ?? 0) + 1);
    const [top] = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    const [category, subcategory] = top![0].split("|") as [string, string];
    return { merchant, direction, name: group[0]!.merchant, category, subcategory, labels: counts.size, rows: group.length };
  });
}

const vec = (v: readonly number[]) => JSON.stringify(v);

/**
 * Adds the merchants that have no vector yet (one embed call per 128 names) and refreshes the label of the others
 * with no call. Returns how many were added and updated.
 */
export async function syncMerchantVectors(db: Db, embedder: Embedder, rows: readonly TruthRow[]): Promise<{ added: number; updated: number }> {
  const keys = merchantKeys(rows);
  const have = new Set((await db.execute("SELECT merchant, direction FROM merchant_vectors")).rows.map((r) => `${r["merchant"]}\u0000${r["direction"]}`));
  const missing = keys.filter((k) => !have.has(`${k.merchant}\u0000${k.direction}`));
  const known = keys.filter((k) => have.has(`${k.merchant}\u0000${k.direction}`));
  // One round trip for all of them: on Turso, one UPDATE per merchant made every ✓ hundreds of requests.
  if (known.length) {
    await db.batch(known.map((k) => ({
      sql: "UPDATE merchant_vectors SET category = ?, subcategory = ?, labels = ?, rows = ? WHERE merchant = ? AND direction = ?",
      args: [k.category, k.subcategory, k.labels, k.rows, k.merchant, k.direction],
    })), "write");
  }
  if (!missing.length) return { added: 0, updated: known.length };
  const vectors = await embedder.embed(missing.map((k) => k.name), "embed");
  await db.batch(missing.map((k, i) => ({
    sql: `INSERT INTO merchant_vectors (merchant, direction, name, category, subcategory, labels, rows, model, vec)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, vector32(?))`,
    args: [k.merchant, k.direction, k.name, k.category, k.subcategory, k.labels, k.rows, embedder.model, vec(vectors[i]!)],
  })), "write");
  return { added: missing.length, updated: known.length };
}

/** Hints start here (spec v10 E3a; study 2026-12-10: at 0.85 the owner's label is among the 3 nearest for 2 in 3). */
export const HINT_MIN = 0.85;

export const hintKey = (merchant: string, direction: Direction) => `${normLabel(merchant)}\u0000${direction}`;

/**
 * Up to k "name -> block / label" hints per merchant (one embed call for all names), keyed by `hintKey`. Merchants
 * with no neighbour at `min` or more get none. `except` leaves known merchants out (the eval's test merchants).
 */
export async function similarHints(
  db: Db, embedder: Embedder, queries: ReadonlyArray<{ merchant: string; direction: Direction }>,
  options: { min?: number; k?: number; except?: ReadonlySet<string> } = {},
): Promise<Map<string, string[]>> {
  const unique = [...new Map(queries.map((q) => [hintKey(q.merchant, q.direction), q])).values()];
  const out = new Map<string, string[]>();
  if (!unique.length) return out;
  const vectors = await embedder.embed(unique.map((q) => q.merchant), "embed");
  for (const [i, q] of unique.entries()) {
    const near = (await nearestMerchants(db, vectors[i]!, q.direction, options.k ?? 3, options.except))
      .filter((n) => n.similarity >= (options.min ?? HINT_MIN) && n.merchant !== normLabel(q.merchant));
    if (near.length) out.set(hintKey(q.merchant, q.direction), near.map((n) => `${n.name} -> ${n.category} / ${n.subcategory}`));
  }
  return out;
}

/**
 * The k nearest known merchants of one direction, closest first. `except` leaves a merchant out (the study asks each
 * month against the others). An exact scan, not `vector_top_k`: the index returns the nearest of both directions, so
 * the few income merchants could get no neighbour at all; a few hundred vectors scan in milliseconds.
 */
export async function nearestMerchants(db: Db, vector: readonly number[], direction: Direction, k = 3, except: ReadonlySet<string> = new Set()): Promise<Neighbour[]> {
  const r = await db.execute({
    sql: `SELECT merchant, name, category, subcategory, labels, 1 - vector_distance_cos(vec, vector32(?)) AS similarity
          FROM merchant_vectors WHERE direction = ? ORDER BY vector_distance_cos(vec, vector32(?)) LIMIT ?`,
    args: [vec(vector), direction, vec(vector), k + except.size],
  });
  return r.rows
    .map((x) => ({
      merchant: String(x["merchant"]), name: String(x["name"]), category: String(x["category"]), subcategory: String(x["subcategory"]),
      labels: Number(x["labels"]), similarity: Number(x["similarity"]),
    }))
    .filter((n) => !except.has(n.merchant))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, k);
}
