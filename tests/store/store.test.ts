import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LocalStore, MemoryStore, checkKey, localFile, scoped, type Store } from "../../src/store/index.js";

const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder().decode(b);

const stores: Array<[string, () => Store]> = [
  ["LocalStore", () => new LocalStore(mkdtempSync(join(tmpdir(), "store-")))],
  ["MemoryStore", () => new MemoryStore()],
];

describe.each(stores)("%s", (_name, make) => {
  it("writes, reads, lists recursively and copies", async () => {
    const s = make();
    await s.write("2026-11/card.xlsx", bytes("a"));
    await s.write("2026-11/sub/bank.xlsx", bytes("b"));
    await s.write("2026-12/x.xlsx", bytes("c"));
    expect(text(await s.read("2026-11/card.xlsx"))).toBe("a");
    expect(await s.list("2026-11")).toEqual(["2026-11/card.xlsx", "2026-11/sub/bank.xlsx"]);
    expect(await s.list()).toHaveLength(3);
    expect(await s.list("2027-01")).toEqual([]);
    await s.copy("2026-12/x.xlsx", "backups/x.xlsx");
    expect(text(await s.read("backups/x.xlsx"))).toBe("c");
  });

  it("knows what exists and changes the eTag with the content", async () => {
    const s = make();
    expect(await s.exists("a.xlsx")).toBe(false);
    expect(await s.eTag("a.xlsx")).toBeNull();
    await s.write("a.xlsx", bytes("one"));
    const first = await s.eTag("a.xlsx");
    await s.write("a.xlsx", bytes("two"));
    expect(await s.exists("a.xlsx")).toBe(true);
    expect(await s.eTag("a.xlsx")).not.toBe(first);
  });

  it("refuses keys that leave the store", async () => {
    const s = make();
    for (const key of ["../evil.xlsx", "/abs.xlsx", "a/../../b", "C:/x.xlsx", "a\\b", ""]) {
      await expect(s.write(key, bytes("x"))).rejects.toThrow(/bad store key/);
    }
  });

  it("scoped() works inside a prefix", async () => {
    const s = make();
    const backups = scoped(s, "backups");
    await backups.write("w.xlsx", bytes("w"));
    expect(await s.exists("backups/w.xlsx")).toBe(true);
    expect(await backups.list()).toEqual(["w.xlsx"]);
    await expect(backups.write("../out.xlsx", bytes("x"))).rejects.toThrow(/bad store key/);
  });
});

describe("helpers", () => {
  it("checkKey accepts plain relative keys", () => {
    expect(checkKey("2026-11/ספטמבר.xlsx")).toBe("2026-11/ספטמבר.xlsx");
  });

  it("localFile splits a path into its folder store and key", () => {
    const dir = mkdtempSync(join(tmpdir(), "lf-"));
    const { store, key } = localFile(join(dir, "book 2026.xlsx"));
    expect(key).toBe("book 2026.xlsx");
    expect(store.where(key)).toBe(join(dir, "book 2026.xlsx"));
  });
});
