import { describe, expect, it } from "vitest";
import { BudgetExceededError, LadderExhaustedError, createCore, type Ladder, type Step } from "../../src/core/index.js";
import { openDb, type Db } from "../../src/db/client.js";
import { callLogger, monthSpend, monthSpendSync } from "../../src/db/spend.js";
import { FakeProvider } from "../../src/providers/fake.js";

const rung = { provider: "fake" as const, model: "fake-strong", maxRetries: 0, timeoutMs: 1000, backoffMs: 1 };
const ladders = Object.fromEntries((["guard", "categorize", "escalate", "ask", "report", "chat"] as Step[]).map((s) => [s, [rung] as Ladder])) as Record<Step, Ladder>;
const request = { system: "s", user: "u" };
// fake-strong: 2 USD per million input tokens, so 100,000 input tokens cost 0.2 USD.
const reply = { text: "ok", usage: { inputTokens: 100_000, outputTokens: 0 } };
const NOW = () => new Date("2026-12-06T10:00:00Z");

async function logged(db: Db, at: string, usd: number) {
  await db.execute({
    sql: "INSERT INTO call_log (at, step, provider, model, input_tokens, output_tokens, cache_read_tokens, cost_usd, latency_ms) VALUES (?, 'categorize', 'fake', 'm', 0, 0, 0, ?, 1)",
    args: [at, usd],
  });
}

function botCore(db: Db, provider = new FakeProvider("fake", [reply])) {
  return { provider, core: createCore({ providers: { fake: provider }, budget: { softUsd: 2, hardUsd: 3 }, ladders, log: callLogger(db), syncSpend: monthSpendSync(db, NOW) }) };
}

describe("monthly budget from call_log (spec v6 D9)", () => {
  it("every call writes one call_log row with its cost and no content", async () => {
    const db = await openDb(":memory:");
    await botCore(db).core.call("categorize", request);
    const rows = (await db.execute("SELECT * FROM call_log")).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ step: "categorize", provider: "fake", model: "fake-strong", input_tokens: 100_000 });
    expect(Number(rows[0]!["cost_usd"])).toBeCloseTo(0.2, 6);
  });

  it("counts only the calendar month asked for", async () => {
    const db = await openDb(":memory:");
    await logged(db, "2026-11-30 23:00:00", 1);
    await logged(db, "2026-12-01 08:00:00", 0.25);
    await logged(db, "2026-12-05 08:00:00", 0.5);
    expect(await monthSpend(db, "2026-12")).toBeCloseTo(0.75, 6);
    expect(await monthSpend(db, "2027-01")).toBe(0);
  });

  it("a cold start after spending X this month reports X, not 0", async () => {
    const db = await openDb(":memory:");
    await logged(db, "2026-12-02 08:00:00", 1.5);
    const { core } = botCore(db);
    await core.call("categorize", request);
    expect(core.budget.spentUsd).toBeCloseTo(1.7, 6); // 1.5 from before the restart + this call
  });

  it("a month already at the hard cap refuses the call before any model is asked", async () => {
    const db = await openDb(":memory:");
    await logged(db, "2026-12-02 08:00:00", 3);
    const { core, provider } = botCore(db);
    const error = await core.call("categorize", request).catch((e: unknown) => e);
    expect(error instanceof BudgetExceededError || (error instanceof LadderExhaustedError && /budget/i.test(String(error)))).toBe(true);
    expect(provider.calls).toHaveLength(0);
  });

  it("spend from another process (a monthly run) counts for the bot's next call", async () => {
    const db = await openDb(":memory:");
    const bot = botCore(db);
    await bot.core.call("categorize", request);
    const run = createCore({ providers: { fake: new FakeProvider("fake", [reply]) }, budget: { softUsd: 0.8, hardUsd: 1 }, ladders, log: callLogger(db) });
    await run.call("categorize", request);
    await bot.core.call("categorize", request);
    expect(bot.core.budget.spentUsd).toBeCloseTo(0.6, 6);
  });

  it("a new month starts from that month's spend", async () => {
    const db = await openDb(":memory:");
    await logged(db, "2026-11-20 08:00:00", 2.9);
    const { core } = botCore(db); // clock says December
    await core.call("categorize", request);
    expect(core.budget.spentUsd).toBeCloseTo(0.2, 6);
  });
});
