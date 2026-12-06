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
