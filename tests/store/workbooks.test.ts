import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { MemoryStore, type Store } from "../../src/store/index.js";
import { bookFor, WorkbookCache, yearOf } from "../../src/store/workbooks.js";
import type { ExtraLabel } from "../../src/db/extra-labels.js";
import { isKnownLabel } from "../../src/categorize/taxonomy.js";
import { labelRows } from "../../src/chat/menus.js";

// Synthetic only: invented labels and amounts. L/N rows 33-47 are the supermarket block, P/R the leisure block.
const SUPER = "סופר, מזון ופארם";
const FUN = "פנאי ובילויים";

function book(months: Record<string, ([string, string, number] | [string, string, number, string])[]>): Uint8Array {
  const wb = XLSX.utils.book_new();
  for (const [name, cells] of Object.entries(months)) {
    const ws: XLSX.WorkSheet = { "!ref": "A1:Z50" };
    for (const [labelRef, valueRef, value, label] of cells) {
      ws[labelRef] = { t: "s", v: label ?? (labelRef.startsWith("L") ? "קניות בסופר" : "בתי קפה") };
      ws[valueRef] = { t: "n", v: value };
    }
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  return new Uint8Array(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer);
}

/** Counts reads and eTag checks, so the tests see when a book is downloaded again. */
function counting(inner: MemoryStore) {
  const n = { reads: 0, tags: 0 };
  const store: Store = { ...inner, read: async (k) => { n.reads++; return inner.read(k); }, eTag: async (k) => { n.tags++; return inner.eTag(k); },
    write: (k, b) => inner.write(k, b), list: (p) => inner.list(p), copy: (a, b) => inner.copy(a, b), exists: (k) => inner.exists(k), where: (k) => inner.where(k) };
  return { store, n };
}

async function setup(extra: ExtraLabel[] = []) {
  const mem = new MemoryStore();
  await mem.write("books 2026.xlsx", book({ "מאי": [["L33", "N33", 120]], "יוני": [["P33", "R33", 45]] }));
  await mem.write("snapshot.xlsx", book({ "מאי": [["P34", "R34", 7]] }));
  const { store, n } = counting(mem);
  const cache = new WorkbookCache({
    books: [{ store, key: "books 2026.xlsx" }, { store, key: "snapshot.xlsx" }],
    aliases: async () => new Map(),
    extraLabels: async () => extra,
  });
  await cache.load();
  return { mem, cache, n };
}

describe("WorkbookCache (spec v6 D8)", () => {
  it("reads the year from the file name", () => {
    expect(yearOf("dir/הוצאות והכנסות 2026.xlsx")).toBe("2026");
    expect(yearOf("snapshot.xlsx")).toBeNull();
    // The month's year file (spec v8 Y1): only the file name's year changes, never a folder's.
    expect(bookFor("2026/הוצאות והכנסות 2026.xlsx", "2027-01")).toBe("2026/הוצאות והכנסות 2027.xlsx");
    expect(bookFor("הוצאות והכנסות 2026.xlsx", "2026-12")).toBe("הוצאות והכנסות 2026.xlsx");
    expect(bookFor("snapshot.xlsx", "2027-01")).toBe("snapshot.xlsx");
  });

  it("loads month totals from dated books and labels from every book, ➕ labels merged in", async () => {
    const { cache } = await setup([{ category: FUN, label: "סדנאות", month: "2026-12", createdBy: "owner" }]);
    expect([...cache.ledger.keys()].sort()).toEqual(["2026-05", "2026-06"]);
    expect(cache.ledger.get("2026-05")).toEqual({ [SUPER]: { "קניות בסופר": 120 } });
    expect(cache.skipped).toEqual(["snapshot.xlsx"]);
    expect(cache.taxonomy[SUPER]).toContain("קניות בסופר");
    expect(cache.taxonomy[FUN]).toEqual(expect.arrayContaining(["בתי קפה", "סדנאות"]));
  });

  it("refresh only checks eTags while nothing changed", async () => {
    const { cache, n } = await setup();
    const reads = n.reads;
    expect(await cache.refresh()).toBe(false);
    expect(n.reads).toBe(reads);
    expect(n.tags).toBe(4);
  });

  it("re-reads after the owner edits a book, updating the same objects in place", async () => {
    const { cache, mem } = await setup();
    const { ledger, taxonomy } = cache;
    await mem.write("books 2026.xlsx", book({ "מאי": [["L33", "N33", 150]], "יולי": [["P33", "R33", 30]] }));
    expect(await cache.refresh()).toBe(true);
    expect(ledger).toBe(cache.ledger);
    expect(taxonomy).toBe(cache.taxonomy);
    expect([...ledger.keys()].sort()).toEqual(["2026-05", "2026-07"]);
    expect(ledger.get("2026-05")![SUPER]!["קניות בסופר"]).toBe(150);
  });

  it("a reload never moves a label already offered: menu buttons point at positions", async () => {
    const { cache, mem } = await setup([{ category: FUN, label: "סדנאות", month: "2026-12", createdBy: "owner" }]);
    const before = [...cache.taxonomy[FUN]!];
    // A new row above the old one in the sheet: sheet order would put it first.
    await mem.write("books 2026.xlsx", book({ "מאי": [["P33", "R33", 5, "אטרקציות"], ["P34", "R34", 45]] }));
    await cache.refresh();
    expect(cache.taxonomy[FUN]!.slice(0, before.length)).toEqual(before);
    expect(cache.taxonomy[FUN]).toContain("אטרקציות");
  });

  it("a label gone from the sheet is blanked in place, never offered or known again", async () => {
    const { cache, mem } = await setup();
    await mem.write("snapshot.xlsx", book({ "מאי": [["L34", "N34", 7]] }));
    await mem.write("books 2026.xlsx", book({ "מאי": [["L33", "N33", 120]], "יוני": [["P33", "R33", 45, "בתי קפה ומאפה"]] }));
    const at = cache.taxonomy[FUN]!.indexOf("בתי קפה");
    await cache.refresh();
    expect(cache.taxonomy[FUN]![at]).toBe("");
    expect(cache.taxonomy[FUN]).toContain("בתי קפה ומאפה");
    expect(isKnownLabel(cache.taxonomy, FUN, "")).toBe(false);
    expect(labelRows(cache.taxonomy[FUN], (i) => `x:${i}`).flat().map((b) => b.text)).not.toContain("");
  });

  it("reads this year's and last year's files by the workbook's name, skips missing ones, and picks up a new one (spec v8 Y6)", async () => {
    const mem = new MemoryStore();
    await mem.write("books 2026.xlsx", book({ "דצמבר": [["L33", "N33", 120]] }));
    const logs: string[] = [];
    const cache = new WorkbookCache({
      books: [{ store: mem, key: "books 2026.xlsx" }, { store: mem, key: "gone 2025.xlsx" }],
      yearBooks: { store: mem, key: "books 2026.xlsx", today: () => "2027-01-05" },
      aliases: async () => new Map(), extraLabels: async () => [], log: (e) => logs.push(e),
    });
    await cache.load(); // "gone 2025.xlsx" and "books 2027.xlsx" do not exist: skipped, no throw
    expect([...cache.ledger.keys()]).toEqual(["2026-12"]);
    expect(logs).toContain("workbooks.missing");
    await mem.write("books 2027.xlsx", book({ "ינואר": [["P33", "R33", 45]] }));
    expect(await cache.refresh()).toBe(true);
    expect([...cache.ledger.keys()].sort()).toEqual(["2026-12", "2027-01"]);
  });

  it("a failed check or read keeps what is in memory", async () => {
    const { cache, mem } = await setup();
    await mem.write("books 2026.xlsx", new Uint8Array([1, 2, 3]));
    mem.read = async () => { throw new Error("offline"); };
    expect(await cache.refresh()).toBe(false);
    expect(cache.ledger.get("2026-05")).toEqual({ [SUPER]: { "קניות בסופר": 120 } });
  });
});
