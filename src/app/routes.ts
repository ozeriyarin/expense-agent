import { readdir, readFile } from "node:fs/promises";
import type { ServerRequest, ServerResponse } from "../server/index.js";
import type { ApiResult } from "./api.js";
import { checkInitData } from "./auth.js";
import { PAGE_CSS, PAGE_HTML } from "./page.js";

// The dashboard's GET routes (spec v14 D1, D2): the page for anyone, /api/* only with a valid initData.

export const CSP = [
  "default-src 'self'",
  "script-src 'self' https://telegram.org",
  // Telegram's script may set inline styles on the page; nothing user-written is ever put in a style.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join("; ");

const COMMON = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };

export interface AppRoutesDeps {
  api: (path: string, query: string) => Promise<ApiResult>;
  botToken: string;
  allowed: ReadonlyMap<number, string>;
  /** Built page scripts by file name ("main.js" -> its text). */
  scripts: ReadonlyMap<string, string>;
  nowSeconds?: () => number;
  log?: (event: string, data: Record<string, unknown>) => void;
}

/** The built page scripts in `dir` (dist/web); an empty map when the page was not built. */
export async function loadScripts(dir: URL): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let names: string[];
  try { names = await readdir(dir); } catch { return out; }
  for (const name of names.filter((n) => /^[a-z-]+\.js$/.test(n))) out.set(name, await readFile(new URL(name, dir), "utf8"));
  return out;
}

export function appRoutes(deps: AppRoutesDeps): (req: ServerRequest) => Promise<ServerResponse | null> {
  const now = deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  const log = deps.log ?? (() => {});
  const file = (body: string, type: string): ServerResponse => ({ status: 200, body, headers: { ...COMMON, "content-type": type, "cache-control": "no-cache" } });

  return async (req) => {
    if (req.path === "/app" || req.path === "/app/") {
      return { status: 200, body: PAGE_HTML, headers: { ...COMMON, "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", "content-security-policy": CSP } };
    }
    if (req.path === "/app/style.css") return file(PAGE_CSS, "text/css; charset=utf-8");
    const script = /^\/app\/([a-z-]+\.js)$/.exec(req.path)?.[1];
    if (script) {
      const body = deps.scripts.get(script);
      return body === undefined ? null : file(body, "text/javascript; charset=utf-8");
    }
    const route = /^\/api\/([a-z]+)$/.exec(req.path)?.[1];
    if (!route) return null;
    const auth = checkInitData(req.headers["x-telegram-init-data"], deps.botToken, deps.allowed, now());
    if (!auth.ok) {
      log("app.unauthorized", { route, reason: auth.reason });
      return { status: 401, body: "", headers: COMMON };
    }
    const r = await deps.api(route, req.query ?? "");
    log("app.api", { route, status: r.status });
    return { status: r.status, body: JSON.stringify(r.json), headers: { ...COMMON, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } };
  };
}
