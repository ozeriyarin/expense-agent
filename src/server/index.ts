import { timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { Db } from "../db/client.js";
import type { TelegramApi, TgUpdate } from "../telegram/api.js";

// The cloud entry (spec v6-deploy D3-D6, D12): routes are listed in docs/design-notes.md.
export interface ServerRequest { method: string; path: string; headers: Record<string, string | undefined>; body: string; /** The raw search string, no "?". */ query?: string }
export interface ServerResponse { status: number; body: string; /** Default: plain text. */ headers?: Record<string, string> }

export type MonthTask = { month: string; chatId: number };
export type Task = ({ kind: "month" } & MonthTask) | ({ kind: "approve" } & MonthTask) | { kind: "remind" };

export interface ServerDeps {
  db: Db;
  webhookSecret: string;
  handleUpdate: (update: TgUpdate) => Promise<void>;
  /** True when the bearer token is a Google OIDC token for our task caller (checked by the injected verifier). */
  verifyTaskToken: (token: string) => Promise<boolean>;
  tasks: { month: (t: MonthTask) => Promise<void>; approve: (t: MonthTask) => Promise<void>; remind: () => Promise<void> };
  log?: (event: string, data: Record<string, unknown>) => void;
  /** The dashboard's GET routes (spec v14 D1); null when the path is not one of them. */
  app?: (req: ServerRequest) => Promise<ServerResponse | null>;
}

export const MAX_BODY_BYTES = 1024 * 1024;
const reply = (status: number, body = ""): ServerResponse => ({ status, body });

function sameSecret(given: string | undefined, expected: string): boolean {
  if (!given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function monthTask(body: string): MonthTask | null {
  try {
    const p = JSON.parse(body) as { month?: unknown; chatId?: unknown };
    if (typeof p.month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(p.month)) return null;
    if (typeof p.chatId !== "number" || !Number.isSafeInteger(p.chatId)) return null;
    return { month: p.month, chatId: p.chatId };
  } catch { return null; }
}

export function createHandler(deps: ServerDeps): (req: ServerRequest) => Promise<ServerResponse> {
  const log = deps.log ?? (() => {});

  async function telegram(req: ServerRequest): Promise<ServerResponse> {
    if (!sameSecret(req.headers["x-telegram-bot-api-secret-token"], deps.webhookSecret)) {
      log("webhook.bad_secret", {});
      return reply(401);
    }
    let update: TgUpdate;
    try { update = JSON.parse(req.body) as TgUpdate; } catch { return reply(400); }
    if (!Number.isSafeInteger(update?.update_id)) return reply(400);
    // Telegram re-sends an update it saw no quick answer for; the first one in wins, a repeat is dropped.
    const fresh = await deps.db.execute({ sql: "INSERT OR IGNORE INTO tg_updates (update_id) VALUES (?)", args: [update.update_id] });
    if (fresh.rowsAffected === 0) { log("webhook.repeat", { update_id: update.update_id }); return reply(200); }
    await deps.db.execute("DELETE FROM tg_updates WHERE received_at < datetime('now', '-7 days')");
    try { await deps.handleUpdate(update); }
    catch (error) { log("chat.handler_error", { message: error instanceof Error ? error.message : String(error) }); }
    // Always 200 once accepted: a failure is logged and told to the owner by the chat, never retried by Telegram.
    return reply(200);
  }

  async function task(name: string, req: ServerRequest): Promise<ServerResponse> {
    const token = /^Bearer (.+)$/.exec(req.headers["authorization"] ?? "")?.[1];
    if (!token || !(await deps.verifyTaskToken(token).catch(() => false))) {
      log("task.unauthorized", { name });
      return reply(401);
    }
    if (name === "remind") { await deps.tasks.remind(); return reply(200); }
    const t = monthTask(req.body);
    if (!t) return reply(400);
    if (name === "month") await deps.tasks.month(t);
    else await deps.tasks.approve(t);
    return reply(200);
  }

  return async (req) => {
    if (req.method === "POST" && req.path === "/telegram") return telegram(req);
    const name = req.method === "POST" ? /^\/tasks\/(month|approve|remind)$/.exec(req.path)?.[1] : undefined;
    if (name) return task(name, req);
    if (req.method === "GET" && deps.app) {
      const r = await deps.app(req);
      if (r) return r;
    }
    return reply(404);
  };
}

/** Telegram refuses messages over 4096 characters. */
export const TG_MAX_TEXT = 4096;

/** Month actions as tasks; a finished task answers 2xx even if its reply fails, since a retry re-runs the month. */
export function taskRunners(
  actions: { run: (month: string, chatId: number) => Promise<string>; approve: (month: string, chatId?: number) => Promise<string>; remind: (owner: number | undefined) => Promise<unknown> },
  tg: TelegramApi,
  ownerChat: number | undefined,
  log: (event: string, data: Record<string, unknown>) => void = () => {},
): ServerDeps["tasks"] {
  const reply = async (chatId: number, text: string) => {
    const clipped = text.length > TG_MAX_TEXT ? `${text.slice(0, TG_MAX_TEXT - 2)}\n…` : text;
    try { await tg.sendMessage(chatId, clipped); }
    catch (error) { log("task.reply_failed", { message: error instanceof Error ? error.message : String(error) }); }
  };
  return {
    month: async ({ month, chatId }) => { await reply(chatId, await actions.run(month, chatId)); },
    approve: async ({ month, chatId }) => { await reply(chatId, await actions.approve(month, chatId)); },
    remind: async () => { await actions.remind(ownerChat); },
  };
}

/** In the cloud ▶ and ✓ only queue the work and answer at once (D4); the task's reply comes as a new message. */
export function queuedMonthHooks(enqueue: (task: Task) => Promise<void>, log: (event: string, data: Record<string, unknown>) => void = () => {}) {
  const queue = async (task: Task, started: string) => {
    try { await enqueue(task); return started; }
    catch (error) {
      log("task.enqueue_failed", { kind: task.kind, message: error instanceof Error ? error.message : String(error) });
      return "לא הצלחתי להתחיל את זה בענן. נסו שוב בעוד דקה; אם זה חוזר, הפרטים בלוג.";
    }
  };
  return {
    onRunMonth: (month: string, chatId: number) => queue({ kind: "month", month, chatId }, "הריצה התחילה ברקע, ההודעות יגיעו כאן."),
    onApproveMonth: (month: string, chatId: number) => queue({ kind: "approve", month, chatId }, "מאשר ומחליף… התשובה תגיע כאן."),
  };
}

/** The node:http wrapper Cloud Run talks to. Bodies over 1 MB get 413; a crash inside gets 500. */
export function serve(handler: (req: ServerRequest) => Promise<ServerResponse>, port: number, log: (event: string, data: Record<string, unknown>) => void = () => {}): Server {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooBig = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        // Answer at once and drop the rest of the body.
        if (!tooBig) { tooBig = true; chunks.length = 0; res.writeHead(413, { connection: "close" }).end(); }
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (tooBig) return;
      const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
      const url = req.url ?? "/";
      const at = url.indexOf("?");
      const path = at < 0 ? url : url.slice(0, at);
      const query = at < 0 ? "" : url.slice(at + 1);
      handler({ method: req.method ?? "GET", path, query, headers, body: Buffer.concat(chunks).toString("utf8") })
        .then((r) => res.writeHead(r.status, r.headers ?? { "content-type": "text/plain; charset=utf-8" }).end(r.body))
        .catch((error: unknown) => {
          log("server.error", { path, message: error instanceof Error ? error.message : String(error) });
          if (!res.headersSent) res.writeHead(500).end();
        });
    });
  });
  return server.listen(port);
}
