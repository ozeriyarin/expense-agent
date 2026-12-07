import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { openDb } from "../../src/db/client.js";
import { MAX_BODY_BYTES, createHandler, queuedMonthHooks, serve, taskRunners, type ServerDeps, type ServerRequest, type Task } from "../../src/server/index.js";
import { FakeTelegram, type TgUpdate } from "../../src/telegram/api.js";

// Random per run: the tests need a value to compare, never a real one.
const HOOK_HEADER = randomUUID();
const TASK_TOKEN = randomUUID();

async function setup(over: Partial<ServerDeps> = {}) {
  const db = await openDb(":memory:");
  const handled: TgUpdate[] = [];
  const ran: string[] = [];
  const handler = createHandler({
    db,
    webhookSecret: HOOK_HEADER,
    handleUpdate: async (u) => { handled.push(u); },
    verifyTaskToken: async (t) => t === TASK_TOKEN,
    tasks: {
      month: async (t) => { ran.push(`month ${t.month} ${t.chatId}`); },
      approve: async (t) => { ran.push(`approve ${t.month} ${t.chatId}`); },
      remind: async () => { ran.push("remind"); },
    },
    ...over,
  });
  return { db, handler, handled, ran };
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}): ServerRequest =>
  ({ method: "POST", path, headers, body: typeof body === "string" ? body : JSON.stringify(body) });
const update = (id: number) => ({ update_id: id, message: { message_id: 1, chat: { id: 5 }, text: "hi" } });
const hook = { "x-telegram-bot-api-secret-token": HOOK_HEADER };
const auth = { authorization: `Bearer ${TASK_TOKEN}` };

describe("webhook (spec v6 D3)", () => {
  it("refuses a call without the right header value with 401 and handles nothing", async () => {
    const { handler, handled } = await setup();
    expect((await handler(post("/telegram", update(1)))).status).toBe(401);
    expect((await handler(post("/telegram", update(1), { "x-telegram-bot-api-secret-token": "wrong" }))).status).toBe(401);
    expect((await handler(post("/telegram", update(1), { "x-telegram-bot-api-secret-token": `${HOOK_HEADER}x` }))).status).toBe(401);
    expect(handled).toHaveLength(0);
  });

  it("handles each update_id once; a re-sent update gets 200 and is dropped", async () => {
    const { handler, handled } = await setup();
    expect((await handler(post("/telegram", update(7), hook))).status).toBe(200);
    expect((await handler(post("/telegram", update(7), hook))).status).toBe(200);
    expect((await handler(post("/telegram", update(8), hook))).status).toBe(200);
    expect(handled.map((u) => u.update_id)).toEqual([7, 8]);
  });

  it("answers 200 even when the chat throws, so Telegram does not retry, and 400 on a broken body", async () => {
    const { handler } = await setup({ handleUpdate: async () => { throw new Error("boom"); } });
    expect((await handler(post("/telegram", update(9), hook))).status).toBe(200);
    expect((await handler(post("/telegram", "{not json", hook))).status).toBe(400);
    expect((await handler(post("/telegram", { no: "id" }, hook))).status).toBe(400);
  });
});

describe("tasks (spec v6 D4-D6)", () => {
  it("needs a valid OIDC bearer token: 401 without one, with a bad one, or with another scheme", async () => {
    const { handler, ran } = await setup();
    const body = { month: "2026-12", chatId: 5 };
    expect((await handler(post("/tasks/month", body))).status).toBe(401);
    expect((await handler(post("/tasks/month", body, { authorization: "Bearer nope" }))).status).toBe(401);
    expect((await handler(post("/tasks/remind", {}, { authorization: `Basic ${TASK_TOKEN}` }))).status).toBe(401);
    expect(ran).toEqual([]);
  });

  it("a verifier that throws counts as a refusal", async () => {
    const { handler } = await setup({ verifyTaskToken: async () => { throw new Error("keys unreachable"); } });
    expect((await handler(post("/tasks/remind", {}, auth))).status).toBe(401);
  });

  it("runs month, approve and remind with a good token, and checks the payload", async () => {
    const { handler, ran } = await setup();
    expect((await handler(post("/tasks/month", { month: "2026-12", chatId: 5 }, auth))).status).toBe(200);
    expect((await handler(post("/tasks/approve", { month: "2026-12", chatId: 5 }, auth))).status).toBe(200);
    expect((await handler(post("/tasks/remind", {}, auth))).status).toBe(200);
    expect((await handler(post("/tasks/month", { month: "2026-13", chatId: 5 }, auth))).status).toBe(400);
    expect((await handler(post("/tasks/month", { month: "2026-12", chatId: "5" }, auth))).status).toBe(400);
    expect(ran).toEqual(["month 2026-12 5", "approve 2026-12 5", "remind"]);
  });
});

describe("everything else (spec v6 D12)", () => {
  it("is 404, including GET on known paths and unknown tasks", async () => {
    const { handler } = await setup();
    for (const [method, path] of [["GET", "/"], ["GET", "/telegram"], ["GET", "/tasks/remind"], ["POST", "/tasks/delete"], ["POST", "/admin"], ["POST", "/telegram/x"]]) {
      expect((await handler({ method: method!, path: path!, headers: {}, body: "" })).status).toBe(404);
    }
  });
});

describe("cloud wiring", () => {
  it("▶ and ✓ only queue a task and answer at once", async () => {
    const queued: Task[] = [];
    const hooks = queuedMonthHooks(async (t) => { queued.push(t); });
    expect(await hooks.onRunMonth("2026-12", 5)).toMatch(/ברקע/);
    expect(await hooks.onApproveMonth("2026-12", 5)).toMatch(/מאשר/);
    expect(queued).toEqual([{ kind: "month", month: "2026-12", chatId: 5 }, { kind: "approve", month: "2026-12", chatId: 5 }]);
  });

  it("a task's reply goes to the chat that asked; remind goes to the owner", async () => {
    const tg = new FakeTelegram();
    const reminded: Array<number | undefined> = [];
    const runners = taskRunners({ run: async (m) => `ran ${m}`, approve: async (m) => `approved ${m}`, remind: async (o) => { reminded.push(o); } }, tg, 111);
    await runners.month({ month: "2026-12", chatId: 5 });
    await runners.approve({ month: "2026-12", chatId: 6 });
    await runners.remind();
    expect(tg.sent.map((s) => `${s.chatId} ${s.text}`)).toEqual(["5 ran 2026-12", "6 approved 2026-12"]);
    expect(reminded).toEqual([111]);
  });

  it("a finished task answers OK even when the reply fails, and long replies are cut to Telegram's limit", async () => {
    const tg = new FakeTelegram();
    const logged: string[] = [];
    const runs: string[] = [];
    const runners = taskRunners({ run: async (m) => { runs.push(m); return "x".repeat(5000); }, approve: async () => "ok", remind: async () => {} }, tg, 1, (e) => logged.push(e));
    await runners.month({ month: "2026-12", chatId: 5 });
    expect(tg.sent[0]!.text.length).toBeLessThanOrEqual(4096);
    tg.sendMessage = async () => { throw new Error("telegram 400"); };
    await expect(runners.month({ month: "2026-12", chatId: 5 })).resolves.toBeUndefined();
    expect(logged).toEqual(["task.reply_failed"]);
    expect(runs).toHaveLength(2);
  });

  it("▶ answers with a retry hint when the queue refuses, instead of staying silent", async () => {
    const logged: string[] = [];
    const hooks = queuedMonthHooks(async () => { throw new Error("403"); }, (e) => logged.push(e));
    expect(await hooks.onRunMonth("2026-12", 5)).toMatch(/לא הצלחתי/);
    expect(logged).toEqual(["task.enqueue_failed"]);
  });
});

describe("node:http wrapper", () => {
  const servers: Array<{ close: () => void }> = [];
  afterAll(() => { for (const s of servers) s.close(); });

  it("passes method, path without query, headers and body through, and refuses bodies over 1 MB", async () => {
    const seen: ServerRequest[] = [];
    const server = serve(async (req) => { seen.push(req); return { status: 204, body: "" }; }, 0);
    servers.push(server);
    await new Promise((r) => server.once("listening", r));
    const port = (server.address() as { port: number }).port;
    const ok = await fetch(`http://127.0.0.1:${port}/telegram?x=1`, { method: "POST", headers: { "x-test": "v" }, body: "{}" });
    expect(ok.status).toBe(204);
    expect(seen[0]).toMatchObject({ method: "POST", path: "/telegram", body: "{}" });
    expect(seen[0]!.headers["x-test"]).toBe("v");
    const big = await fetch(`http://127.0.0.1:${port}/telegram`, { method: "POST", body: "x".repeat(MAX_BODY_BYTES + 10) }).catch(() => null);
    if (big) expect(big.status).toBe(413);
    expect(seen).toHaveLength(1);
  });
});
