import { createHmac, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkInitData, MAX_AGE_SECONDS, signInitData } from "../../src/app/auth.js";

// Random per run: never a real bot token.
const TOKEN = `1:${randomUUID()}`;
const NOW = 1_800_000_000;
const allowed = new Map([[42, "Owner"]]);
const fields = (over: Record<string, string> = {}) => ({ auth_date: String(NOW - 10), query_id: "q1", user: JSON.stringify({ id: 42, first_name: "A" }), ...over });

describe("initData check (spec v14 D2)", () => {
  it("accepts a correctly signed payload from an allowed user", () => {
    expect(checkInitData(signInitData(fields(), TOKEN), TOKEN, allowed, NOW)).toEqual({ ok: true, userId: 42 });
  });

  it("accepts a payload whose hash covers a signature field, and one whose hash leaves it out", () => {
    expect(checkInitData(signInitData(fields({ signature: "abc" }), TOKEN), TOKEN, allowed, NOW).ok).toBe(true);
    const params = new URLSearchParams(fields());
    const secret = createHmac("sha256", "WebAppData").update(TOKEN).digest();
    const check = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join("\n");
    params.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
    params.set("signature", "abc");
    expect(checkInitData(params.toString(), TOKEN, allowed, NOW).ok).toBe(true);
  });

  it("refuses a wrong hash, a changed field, another token and a missing payload", () => {
    const good = signInitData(fields(), TOKEN);
    expect(checkInitData(good.replace(/hash=[0-9a-f]/, (m) => (m.endsWith("0") ? m.slice(0, -1) + "1" : m.slice(0, -1) + "0")), TOKEN, allowed, NOW)).toEqual({ ok: false, reason: "bad_hash" });
    expect(checkInitData(good.replace("query_id=q1", "query_id=q2"), TOKEN, allowed, NOW)).toEqual({ ok: false, reason: "bad_hash" });
    expect(checkInitData(good, `2:${randomUUID()}`, allowed, NOW)).toEqual({ ok: false, reason: "bad_hash" });
    expect(checkInitData("hash=zz", TOKEN, allowed, NOW)).toEqual({ ok: false, reason: "bad_hash" });
    expect(checkInitData(undefined, TOKEN, allowed, NOW)).toEqual({ ok: false, reason: "missing" });
    expect(checkInitData("", TOKEN, allowed, NOW)).toEqual({ ok: false, reason: "missing" });
  });

  it("refuses an auth_date over an hour old or from the future", () => {
    expect(checkInitData(signInitData(fields({ auth_date: String(NOW - MAX_AGE_SECONDS - 1) }), TOKEN), TOKEN, allowed, NOW)).toEqual({ ok: false, reason: "expired" });
    expect(checkInitData(signInitData(fields({ auth_date: String(NOW + 3600) }), TOKEN), TOKEN, allowed, NOW)).toEqual({ ok: false, reason: "expired" });
    expect(checkInitData(signInitData(fields({ auth_date: "x" }), TOKEN), TOKEN, allowed, NOW)).toEqual({ ok: false, reason: "expired" });
  });

  it("refuses a user off the list, and a payload with no user", () => {
    expect(checkInitData(signInitData(fields({ user: JSON.stringify({ id: 7 }) }), TOKEN), TOKEN, allowed, NOW)).toEqual({ ok: false, reason: "not_allowed" });
    const noUser = fields();
    delete (noUser as Partial<typeof noUser>).user;
    expect(checkInitData(signInitData(noUser, TOKEN), TOKEN, allowed, NOW)).toEqual({ ok: false, reason: "not_allowed" });
    expect(checkInitData(signInitData(fields({ user: "{" }), TOKEN), TOKEN, allowed, NOW)).toEqual({ ok: false, reason: "not_allowed" });
  });
});
