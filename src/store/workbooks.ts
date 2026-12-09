import * as XLSX from "xlsx";
import { taxonomyFromSheets, type Aliases, type Taxonomy } from "../categorize/taxonomy.js";
import { sheetTerms, sheetTotals, type Ledger, type Terms } from "../chat/ledger.js";
import { mergeExtraLabels, type ExtraLabel } from "../db/extra-labels.js";
import { HEBREW_MONTHS, snapshotOf } from "../eval/truth.js";
import type { Store } from "./index.js";

/**
 * The workbooks in memory (spec v6-deploy D8): every year's book is read once, its labels and month totals kept with
 * the file's eTag; `refresh()` asks each store for the eTag (one small call per book) and re-reads only on a change,
 * e.g. after the owner edited the sheet in Excel. Same code on the PC (local files) and in the cloud (OneDrive).
 * `ledger` and `taxonomy` are updated in place, so the chat and the month actions keep the same objects.
 */
export interface BookRef { store: Store; key: string }

/** A book's year is the first 20xx in its file name ("הוצאות והכנסות 2026.xlsx"); without one it gives labels only. */
export const yearOf = (key: string) => key.split("/").at(-1)!.match(/20\d\d/)?.[0] ?? null;

/** The month's year file: the workbook's name with its year swapped for the month's (spec v8 Y1); no year, no change. */
export function bookFor(workbook: string, month: string): string {
  const slash = workbook.lastIndexOf("/") + 1;
  return workbook.slice(0, slash) + workbook.slice(slash).replace(/20\d\d/, month.slice(0, 4));
}

export const parseBook = (bytes: Uint8Array) => XLSX.read(bytes, { type: "buffer", cellFormula: true });

export class WorkbookCache {
  readonly ledger: Ledger = new Map();
  readonly taxonomy: Taxonomy = {};
  /** "YYYY-MM" -> each label's separate amounts in the sheet, for "פירוט" when the rows have no names (spec v9 P4). */
  readonly terms: Map<string, Terms> = new Map();
  /** Books with no year in the name: used for labels, not for past months. */
  skipped: string[] = [];
  private tags: (string | null)[] = [];

  constructor(private readonly o: {
    books: BookRef[];
    /** The written workbook: this year's and last year's files by its name are read too, when they exist (spec v8 Y6). */
    yearBooks?: BookRef & { today: () => string };
    aliases: () => Promise<Aliases>;
    /** ➕ labels of months not yet closed (spec v6 D10), merged into the menus on every load. */
    extraLabels: () => Promise<readonly ExtraLabel[]>;
    log?: (event: string, data: Record<string, unknown>) => void;
  }) {}

  /** The listed books plus the year files by the workbook's name, each once. */
  private list(): BookRef[] {
    const y = this.o.yearBooks;
    const year = Number((y?.today() ?? "").slice(0, 4));
    const derived = y && year ? [year - 1, year].map((n) => ({ store: y.store, key: bookFor(y.key, `${n}-01`) })) : [];
    const all = [...this.o.books, ...derived];
    // Same file through two store objects (the PC bot opens one per path) counts once.
    return all.filter((b, i) => all.findIndex((c) => c.store.where(c.key) === b.store.where(b.key)) === i);
  }

  /** Reads every book that exists and rebuilds labels and months; a missing one is skipped, never fatal. */
  async load(): Promise<void> {
    const list = this.list();
    const [tags, aliases, extra] = await Promise.all([
      Promise.all(list.map((b) => b.store.eTag(b.key))),
      this.o.aliases(),
      this.o.extraLabels(),
    ]);
    const missing = list.filter((_, i) => tags[i] === null).map((b) => b.key);
    if (missing.length) this.o.log?.("workbooks.missing", { keys: missing });
    const books = await Promise.all(list.filter((_, i) => tags[i] !== null).map(async (b) => ({ key: b.key, wb: parseBook(await b.store.read(b.key)) })));
    const ledger: Ledger = new Map();
    const terms = new Map<string, Terms>();
    const skipped: string[] = [];
    for (const { key, wb } of books) {
      const year = yearOf(key);
      if (!year) { skipped.push(key); continue; }
      HEBREW_MONTHS.forEach((name, i) => {
        const t = wb.Sheets[name] ? sheetTotals(snapshotOf(wb.Sheets[name]), aliases) : null;
        if (t) ledger.set(`${year}-${String(i + 1).padStart(2, "0")}`, t);
        if (t) terms.set(`${year}-${String(i + 1).padStart(2, "0")}`, sheetTerms(wb.Sheets[name]!, aliases));
      });
    }
    const sheets = books.flatMap(({ wb }) => HEBREW_MONTHS.flatMap((m) => (wb.Sheets[m] ? [snapshotOf(wb.Sheets[m])] : [])));
    const taxonomy = mergeExtraLabels(taxonomyFromSheets(sheets, aliases), extra);
    // Swap in place only after everything parsed, so a failed read leaves the old state whole.
    this.ledger.clear();
    for (const [k, v] of ledger) this.ledger.set(k, v);
    this.terms.clear();
    for (const [k, v] of terms) this.terms.set(k, v);
    // Buttons carry a label's position: a gone label is blanked in place (menus skip it), new ones are appended.
    for (const [category, list] of Object.entries(this.taxonomy)) {
      const now = new Set(taxonomy[category] ?? []);
      list.forEach((l, i) => { if (l && !now.has(l)) list[i] = ""; });
    }
    for (const [category, labels] of Object.entries(taxonomy)) {
      const list = (this.taxonomy[category] ??= []);
      for (const l of labels) if (!list.includes(l)) list.push(l);
    }
    this.skipped = skipped;
    this.tags = tags;
    this.o.log?.("workbooks.loaded", { books: books.length, months: ledger.size });
  }

  /** Re-reads when any book changed; true if it did. A failed check keeps what is in memory. */
  async refresh(): Promise<boolean> {
    try {
      const now = await Promise.all(this.list().map((b) => b.store.eTag(b.key)));
      if (now.length === this.tags.length && now.every((t, i) => t === this.tags[i])) return false;
      await this.load();
      return true;
    } catch (error) {
      this.o.log?.("workbooks.refresh_failed", { message: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }
}
