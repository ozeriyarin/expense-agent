import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "../../src/db/client.js";
import { LocalStore } from "../../src/store/index.js";
import { markReminded, previousMonth, reminderDue, reminderText, saveUpload } from "../../src/month/reminder.js";

describe("monthly reminder (milestone 6)", () => {
  it("is due on days 1-3 for the month that ended, once", async () => {
    const db = await openDb(":memory:");
    expect(previousMonth("2027-01-01")).toBe("2026-12");
    expect(await reminderDue(db, "2026-12-01")).toBe("2026-11");
    await markReminded(db, "2026-11");
    expect(await reminderDue(db, "2026-12-02")).toBeNull();
    expect(await reminderDue(db, "2027-01-03")).toBe("2026-12");
    expect(reminderText("2026-11")).toContain("נובמבר 2026 הסתיים");
  });

  it("is not due after the 3rd, nor for a month that already has a run (bug 2026-12-07)", async () => {
    const db = await openDb(":memory:");
    expect(await reminderDue(db, "2026-12-04")).toBeNull();
    await db.execute("INSERT INTO month_runs (month, stage) VALUES ('2026-11', 'gate')");
    expect(await reminderDue(db, "2026-12-02")).toBeNull();
  });

  it("saves only xlsx exports under the month, never outside it, and numbers a repeated name", async () => {
    const root = mkdtempSync(join(tmpdir(), "exports-"));
    const store = new LocalStore(root);
    const bytes = new Uint8Array([1, 2, 3]);
    expect(await saveUpload(store, "2026-11", "card.xlsx", bytes)).toEqual({ saved: "card.xlsx", count: 1 });
    expect(await saveUpload(store, "2026-11", "card.xlsx", bytes)).toEqual({ saved: "card (2).xlsx", count: 2 });
    expect(await saveUpload(store, "2026-11", "../../evil.xlsx", bytes)).toEqual({ saved: "evil.xlsx", count: 3 });
    expect(existsSync(join(root, "2026-11", "evil.xlsx"))).toBe(true);
    expect(await saveUpload(store, "2026-11", "notes.pdf", bytes)).toHaveProperty("refused");
    const long = `${"א".repeat(120)}.xlsx`; // cut to 70 characters, and a repeat still gets its own number
    expect(await saveUpload(store, "2026-11", long, bytes)).toEqual({ saved: `${"א".repeat(70)}.xlsx`, count: 4 });
    expect(await saveUpload(store, "2026-11", long, bytes)).toEqual({ saved: `${"א".repeat(70)} (2).xlsx`, count: 5 });
    expect(readFileSync(join(root, "2026-11", "card.xlsx"))).toEqual(Buffer.from(bytes));
  });
});
