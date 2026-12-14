import { createHmac, timingSafeEqual } from "node:crypto";

/** Why a Mini App call was refused; logged without the data itself (spec v14 D2). */
export type AuthFailure = "missing" | "bad_hash" | "expired" | "not_allowed";

export const MAX_AGE_SECONDS = 60 * 60;

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

/** Every field but the excluded ones, sorted, `key=value` joined by line feeds (Telegram's data-check-string). */
function checkString(params: URLSearchParams, exclude: readonly string[]): string {
  return [...params.entries()].filter(([k]) => !exclude.includes(k)).map(([k, v]) => `${k}=${v}`).sort().join("\n");
}

/** Telegram.WebApp.initData checked as Telegram documents it (spec v14 D2; steps in docs/design-notes.md "app"). */
export function checkInitData(raw: string | undefined, botToken: string, allowed: ReadonlyMap<number, string>, nowSeconds: number):
  { ok: true; userId: number } | { ok: false; reason: AuthFailure } {
  if (!raw || !botToken) return { ok: false, reason: "missing" };
  const params = new URLSearchParams(raw);
  const hash = params.get("hash");
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return { ok: false, reason: "bad_hash" };
  const given = Buffer.from(hash, "hex");
  const secret = hmac("WebAppData", botToken);
  const matches = (exclude: readonly string[]) => timingSafeEqual(hmac(secret, checkString(params, exclude)), given);
  if (!matches(["hash"]) && !(params.has("signature") && matches(["hash", "signature"]))) return { ok: false, reason: "bad_hash" };

  const authDate = Number(params.get("auth_date"));
  if (!Number.isFinite(authDate) || nowSeconds - authDate > MAX_AGE_SECONDS || authDate - nowSeconds > 60) return { ok: false, reason: "expired" };
  let userId: unknown;
  try { userId = (JSON.parse(params.get("user") ?? "null") as { id?: unknown } | null)?.id; } catch { userId = undefined; }
  if (typeof userId !== "number" || !allowed.has(userId)) return { ok: false, reason: "not_allowed" };
  return { ok: true, userId };
}

/** Builds a correctly signed initData string; for tests and for nothing else. */
export function signInitData(fields: Record<string, string>, botToken: string): string {
  const params = new URLSearchParams(fields);
  const secret = hmac("WebAppData", botToken);
  params.set("hash", hmac(secret, checkString(params, ["hash"])).toString("hex"));
  return params.toString();
}
