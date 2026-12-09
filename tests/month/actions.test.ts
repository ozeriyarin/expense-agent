import * as XLSX from "xlsx";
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

describe("month actions: the reminder (bug 2026-12-07)", () => {
  it("a bot started on the 7th sends nothing for the month before", async () => {
    const tg = new FakeTelegram();
    const actions = monthActions(await deps({ tg, today: () => "2026-12-07" }));
    expect(await actions.remind(111)).toBeNull();
    expect(tg.sent).toEqual([]);
  });

  it("on the 1st it sends once, and never for a month that already has a run", async () => {
    const tg = new FakeTelegram();
    const d = await deps({ tg, today: () => "2026-12-01" });
    const actions = monthActions(d);
    expect(await actions.remind(111)).toBe("2026-11");
    expect(await actions.remind(111)).toBeNull();
    expect(tg.sent.map((s) => s.text.split("\n")[0])).toEqual(["נובמבר 2026 הסתיים 🗓️"]);
    await d.db.execute("INSERT INTO month_runs (month, stage) VALUES ('2026-12', 'done')");
    const january = monthActions({ ...d, today: () => "2027-01-01" });
    expect(await january.remind(111)).toBeNull();
  });
});

describe("month actions: next year's file (spec v8 Y2, Y5)", () => {
  /** A synthetic year book: a December sheet with one invented row. */
  function yearBook(): Uint8Array {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, { "!ref": "A1:Z50", H15: { t: "s", v: "שכר דירה" }, J15: { t: "n", v: 100 } }, "דצמבר");
    return new Uint8Array(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer);
  }

  it("December's ✓ offers 📗; make sends a review copy as a file; ok saves it once and reloads; never overwrites", async () => {
    const store = new MemoryStore();
    const tg = new FakeTelegram();
    await store.write("book 2026.xlsx", yearBook());
    await store.write("review.xlsx", yearBook());
    let reloads = 0;
    const d = await deps({ tg, exports: store, books: store, backups: store, today: () => "2027-01-03", afterApprove: () => { reloads++; } });
    await d.db.execute("INSERT INTO month_runs (month, stage, review_path) VALUES ('2026-12', 'review', 'review.xlsx')");
    const actions = monthActions(d);
    expect(await actions.approve("2026-12", 5)).toContain("נסגר");
    expect(tg.sent.at(-1)!.buttons!.flat().map((b) => b.data)).toEqual(["Y:2027:make"]);

    expect(await actions.year("make", 2027, 5)).toContain("עותק לבדיקה");
    expect(tg.documents.map((x) => x.name)).toEqual(["book 2027 לבדיקה.xlsx"]);
    expect(await store.exists("book 2027.xlsx")).toBe(false); // nothing saved before ✓
    expect(tg.sent.at(-1)!.buttons!.flat().map((b) => b.data)).toEqual(["Y:2027:ok", "Y:2027:no"]);

    expect(await actions.year("ok", 2027, 5)).toContain("נשמר ✓");
    expect(await store.exists("book 2027.xlsx")).toBe(true);
    expect(reloads).toBe(2); // after December's ✓ and after the new file
    expect(await actions.year("make", 2027, 5)).toContain("כבר קיים");
    expect(await actions.year("ok", 2027, 5)).toContain("כבר קיים");
  });

  it("a run whose year file is missing offers 📗 instead of failing", async () => {
    const store = new MemoryStore();
    const tg = new FakeTelegram();
    const d = await deps({ tg, exports: store, books: store, backups: store, today: () => "2027-02-01" });
    await d.db.execute("INSERT INTO month_runs (month, stage) VALUES ('2027-01', 'gate')");
    const reply = await monthActions(d).run("2027-01", 5);
    expect(reply).toContain("אין עדיין קובץ ל-2027");
    expect(tg.sent.at(-1)!.buttons!.flat().map((b) => b.data)).toEqual(["Y:2027:make"]);
  });
});

describe("month actions: ✓ after the sheet is written (review fix 2026-12-08)", () => {
  it("a failed reload still answers that the month is closed", async () => {
    const store = new MemoryStore();
    await store.write("book 2026.xlsx", new Uint8Array([1]));
    await store.write("review.xlsx", new Uint8Array([2]));
    const logged: string[] = [];
    const d = await deps({
      exports: store, books: store, backups: store, log: (event: string) => { logged.push(event); },
      afterApprove: async () => { throw new Error("reload down"); },
    });
    await d.db.execute("INSERT INTO month_runs (month, stage, review_path) VALUES ('2026-11', 'review', 'review.xlsx')");
    const reply = await monthActions(d).approve("2026-11");
    expect(reply).toContain("נסגר");
    expect(reply).toContain("יקרא את הגיליון מחדש");
    expect(logged).toEqual(expect.arrayContaining(["month.approved", "month.reload_failed"]));
    expect(logged).not.toContain("month.approve_failed");
  });
});
