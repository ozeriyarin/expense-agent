import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signInitData } from "../../src/app/auth.js";
import { appRoutes, CSP } from "../../src/app/routes.js";
import { createHandler } from "../../src/server/index.js";
import { openDb } from "../../src/db/client.js";

// Random per run: never a real bot token.
const TOKEN = `1:${randomUUID()}`;
const NOW = 1_800_000_000;
const allowed = new Map([[42, "Owner"]]);
const signed = (id: number) => signInitData({ auth_date: String(NOW), user: JSON.stringify({ id }) }, TOKEN);

function setup() {
  const calls: Array<[string, string]> = [];
  const logs: Array<[string, Record<string, unknown>]> = [];
  const routes = appRoutes({
    api: async (path, query) => { calls.push([path, query]); return { status: 200, json: { year: 2026, months: [], blocks: [] } }; },
    botToken: TOKEN, allowed, scripts: new Map([["main.js", "console.log(1)"]]), nowSeconds: () => NOW,
    log: (e, d) => { logs.push([e, d]); },
  });
  const get = (path: string, headers: Record<string, string> = {}, query = "") => routes({ method: "GET", path, headers, body: "", query });
  return { routes, get, calls, logs };
}

describe("dashboard routes (spec v14 D1, D2)", () => {
  it("serves the page with the CSP and its style and script, with no data in them", async () => {
    const { get, calls } = setup();
    const page = (await get("/app"))!;
    expect(page.status).toBe(200);
    expect(page.headers?.["content-security-policy"]).toBe(CSP);
    expect(CSP).toContain("default-src 'self'");
    expect(page.body).toContain('src="/app/main.js"');
    expect((await get("/app/style.css"))!.headers?.["content-type"]).toContain("text/css");
    expect((await get("/app/main.js"))!.body).toBe("console.log(1)");
    expect(await get("/app/other.js")).toBeNull();
    expect(await get("/app/../secret.js")).toBeNull();
    expect(calls).toEqual([]);
  });

  it("answers /api only with valid initData from an allowed user; 401 with no body otherwise, logged without the data", async () => {
    const { get, calls, logs } = setup();
    const ok = (await get("/api/year", { "x-telegram-init-data": signed(42) }, "year=2026"))!;
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body)).toEqual({ year: 2026, months: [], blocks: [] });
    expect(ok.headers?.["cache-control"]).toBe("no-store");
    expect(calls).toEqual([["year", "year=2026"]]);
    for (const headers of [{}, { "x-telegram-init-data": signed(7) }, { "x-telegram-init-data": signed(42).replace(/hash=(.)/, (_, c: string) => `hash=${c === "0" ? "1" : "0"}`) }]) {
      const r = (await get("/api/year", headers))!;
      expect({ status: r.status, body: r.body }).toEqual({ status: 401, body: "" });
    }
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toContain("hash=");
    expect(logs.filter(([e]) => e === "app.unauthorized").map(([, d]) => d["reason"])).toEqual(["missing", "not_allowed", "bad_hash"]);
  });

  it("is reached through the server handler for GET only; other paths stay 404", async () => {
    const { routes } = setup();
    const handler = createHandler({
      db: await openDb(":memory:"), webhookSecret: randomUUID(), handleUpdate: async () => {}, verifyTaskToken: async () => false,
      tasks: { month: async () => {}, approve: async () => {}, remind: async () => {} }, app: routes,
    });
    expect((await handler({ method: "GET", path: "/app", headers: {}, body: "" })).status).toBe(200);
    expect((await handler({ method: "POST", path: "/app", headers: {}, body: "" })).status).toBe(404);
    expect((await handler({ method: "GET", path: "/nothing", headers: {}, body: "" })).status).toBe(404);
  });
});
