import { describe, expect, it } from "vitest";
import { openDb } from "../../src/db/client.js";
import { monthActions, type MonthActionDeps } from "../../src/month/actions.js";
import { MemoryStore } from "../../src/store/index.js";
import { FakeTelegram } from "../../src/telegram/api.js";

async function deps(over: Partial<MonthActionDeps>): Promise<MonthActionDeps> {
  const store = new MemoryStore();
  return {
    db: await openDb(":memory:"), core: {} as never, tg: new FakeTelegram(), taxonomy: {}, exports: store, books: store,
    workbook: "book 2026.xlsx", backups: store, today: () => "2026-12-06", log: () => {}, ...over,
  };
}

describe("month actions: workbook cache hooks (spec v6 D8)", () => {
  it("▶ checks the workbooks for changes before the run starts", async () => {
    const order: string[] = [];
    const busy = Object.assign(new Error("locked"), { code: "EBUSY" });
    const actions = monthActions(await deps({ beforeRun: async () => { order.push("refresh"); throw busy; } }));
    // An open workbook found while refreshing gives the same "close it in Excel" answer as one found by the run.
    expect(await actions.run("2026-11", 5)).toContain("סגור אותו");
    expect(order).toEqual(["refresh"]);
  });
});

describe("month actions: the reminder skips a closed month (bug 2026-12-07)", () => {
  it("sends nothing when the workbook already holds the month, and does not ask again", async () => {
    const tg = new FakeTelegram();
    const asked: string[] = [];
    const actions = monthActions(await deps({ tg, monthInBook: async (m) => { asked.push(m); return true; } }));
    expect(await actions.remind(111)).toBeNull();
    expect(await actions.remind(111)).toBeNull();
    expect(tg.sent).toEqual([]);
    expect(asked).toEqual(["2026-11"]);
  });

  it("sends it when the month is not in the workbook yet", async () => {
    const tg = new FakeTelegram();
    const actions = monthActions(await deps({ tg, monthInBook: async () => false }));
    expect(await actions.remind(111)).toBe("2026-11");
    expect(tg.sent[0]!.text).toContain("נובמבר 2026 הסתיים");
  });
});
