import type { Taxonomy } from "../categorize/taxonomy.js";
import type { Ledger } from "../chat/ledger.js";
import type { Core } from "../core/index.js";
import { summaryOnce } from "../insights/summary.js";
import type { Db } from "../db/client.js";
import { examplesFrom, loadEvalSet } from "../eval/dataset.js";
import type { Store } from "../store/index.js";
import type { TelegramApi } from "../telegram/api.js";
import { approveMonth, runMonth } from "./index.js";
import { telegramNotify } from "./notify.js";
import { markReminded, monthName, reminderDue, reminderText } from "./reminder.js";
import { newYearBook } from "../export/new-year.js";
import { bookFor } from "../store/workbooks.js";
import type { Embedder } from "../providers/voyage.js";

/**
 * ▶ run, ✓ approve and the reminder on the 1st, shared by the PC bot (called in place) and the cloud server (called
 * from a Cloud Tasks / Scheduler request), so both run the same code (spec v6-deploy D4, D5).
 */
export interface MonthActionDeps {
  db: Db;
  core: Core;
  tg: TelegramApi;
  taxonomy: Taxonomy;
  exports: Store;
  books: Store;
  workbook: string;
  backups: Store;
  /** Merchant vectors on ✓ (spec v10 E2); missing when there is no VOYAGE_API_KEY. */
  embedder?: Embedder;
  today: () => string;
  log: (event: string, data: Record<string, unknown>) => void;
  /** After ✓: reload whatever the caller keeps from the workbook (the months the bot answers from). */
  afterApprove?: () => void | Promise<void>;
  /** Before ▶: re-read the workbooks if they changed, so the run sees labels edited in Excel (spec v6 D8). */
  beforeRun?: () => Promise<unknown>;
  /** The months the bot answers from, reloaded in place by afterApprove; with it, ✓ adds the budget summary. */
  ledger?: Ledger;
}

/** Excel on the PC (EBUSY/EPERM) and OneDrive (the Graph store maps 423 Locked to EBUSY) both mean "the file is open". */
const isLocked = (error: unknown) => ["EBUSY", "EPERM"].includes(String((error as { code?: string }).code));

/** The new year's review copy, next to it: "הוצאות והכנסות 2027 לבדיקה.xlsx". */
export const yearReviewKey = (target: string) => target.replace(/(\.[^./]+)$/, " לבדיקה$1");

export function monthActions(deps: MonthActionDeps) {
  const { db, log } = deps;

  /** Offers 📗 once the year's file is missing (spec v8 Y5); silent when it exists. */
  async function offerYear(year: number, chatId: number): Promise<void> {
    if (await deps.books.exists(bookFor(deps.workbook, `${year}-01`))) return;
    await deps.tg.sendMessage(chatId, `📗 אין עדיין קובץ ל-${year}. ליצור אותו מהקובץ של ${year - 1}?`, [[{ text: `📗 ליצור את ${year}`, data: `Y:${year}:make` }]]);
  }

  async function approveOnly(month: string): Promise<string> {
    let reply: string;
    try {
      reply = await approveMonth(db, month, { books: deps.books, workbook: deps.workbook, backups: deps.backups, ...(deps.embedder && { embedder: deps.embedder }), log: deps.log }, deps.today());
    } catch (error) {
      log("month.approve_failed", { month, message: error instanceof Error ? error.message : String(error) });
      return isLocked(error) ? "הגיליון פתוח באקסל. סגור אותו ולחץ ✓ שוב." : "ההחלפה נכשלה, הפרטים בלוג.";
    }
    log("month.approved", { month });
    // The month is written; a failed reload or summary must not turn that into "failed".
    try {
      await deps.afterApprove?.();
      // After the reload, so the month just written counts (spec v7 B5c).
      const summary = deps.ledger ? await summaryOnce(db, deps.ledger, month) : null;
      return summary ? `${reply}\n\n${summary}` : reply;
    } catch (error) {
      log("month.reload_failed", { month, message: error instanceof Error ? error.message : String(error) });
      return `${reply}\nהבוט יקרא את הגיליון מחדש בהודעה הבאה.`;
    }
  }

  return {
    /** Runs or continues the month, talking to the chat that tapped ▶; returns the closing reply. */
    async run(month: string, chatId: number): Promise<string> {
      try {
        await deps.beforeRun?.();
        const result = await runMonth(month, {
          db, exports: deps.exports, books: deps.books, workbook: deps.workbook, taxonomy: deps.taxonomy,
          examples: examplesFrom(await loadEvalSet(db)), core: deps.core,
          notify: telegramNotify(db, deps.tg, chatId), log: (line) => log("month.run", { month, line }),
          ...(deps.embedder && { embedder: deps.embedder }),
        });
        log("month.run_stage", { month, stage: result.stage });
        if (result.stage === "book") { await offerYear(Number(month.slice(0, 4)), chatId); return `${monthName(month)}: אין עדיין קובץ ל-${month.slice(0, 4)}, שום דבר לא נכתב.`; }
        const failed = (result.checks ?? []).filter((c) => c.status === "fail").map((c) => `• ${c.title}`);
        if (result.stage === "gate") return ["בדיקת השלמות נכשלה:", ...failed].join("\n");
        return result.stage === "review" || result.stage === "questions" || result.stage === "slots" ? "הריצה עצרה, ההודעות למעלה." : result.message;
      } catch (error) {
        log("month.run_failed", { month, message: error instanceof Error ? error.message : String(error) });
        return isLocked(error) ? "הגיליון פתוח באקסל. סגור אותו ולחץ ▶ שוב." : "הריצה נכשלה, הפרטים בלוג.";
      }
    },

    /** ✓ on the review copy: back up, write the month, reload; returns the reply. After December, offers the next year's file. */
    async approve(month: string, chatId?: number): Promise<string> {
      const reply = await approveOnly(month);
      if (chatId !== undefined && month.endsWith("-12") && /נסגר/.test(reply)) {
        await offerYear(Number(month.slice(0, 4)) + 1, chatId).catch((e: unknown) => log("year.offer_failed", { message: String(e) }));
      }
      return reply;
    },

    /** 📗 taps: "make" builds the review copy of `year` from the year before and sends it; "ok" saves it. */
    async year(op: string, year: number, chatId: number): Promise<string> {
      const target = bookFor(deps.workbook, `${year}-01`);
      const review = yearReviewKey(target);
      try {
        if (await deps.books.exists(target)) return `📗 הקובץ של ${year} כבר קיים, לא נגעתי בו.`;
        if (op === "make") {
          const source = bookFor(deps.workbook, `${year - 1}-01`);
          if (!(await deps.books.exists(source))) return `📗 אין קובץ של ${year - 1} להעתיק ממנו.`;
          const bytes = newYearBook(await deps.books.read(source));
          await deps.books.write(review, bytes);
          await deps.tg.sendDocument(chatId, { name: review.split("/").at(-1)!, bytes }, `📗 ${year}: עותק לבדיקה`);
          await deps.tg.sendMessage(chatId, `📗 קובץ ${year} מוכן לבדיקה: 12 חודשים בלי סכומים, שמות השורות מדצמבר ${year - 1}, "המאזן שלי" כמו שהוא.`,
            [[{ text: "✓ לשמור", data: `Y:${year}:ok` }, { text: "✗ לא עכשיו", data: `Y:${year}:no` }]]);
          log("year.review", { year });
          return "📗 שלחתי עותק לבדיקה.";
        }
        if (op === "ok") {
          if (!(await deps.books.exists(review))) return `📗 אין עותק לבדיקה של ${year}. לחץ שוב על "📗 ליצור".`;
          await deps.books.copy(review, target);
          log("year.created", { year });
          await deps.afterApprove?.();
          return `📗 קובץ ${year} נשמר ✓ (${target.split("/").at(-1)})`;
        }
        return `📗 לא נוצר. אפשר ליצור אחר כך מהכפתור.`;
      } catch (error) {
        log("year.failed", { year, op, message: error instanceof Error ? error.message : String(error) });
        return isLocked(error) ? "הגיליון פתוח באקסל. סגור אותו ונסה שוב." : "יצירת הקובץ נכשלה, הפרטים בלוג.";
      }
    },

    /** The reminder for the month that ended, once per month; safe to call as often as wanted. */
    async remind(ownerChat: number | undefined): Promise<string | null> {
      if (ownerChat === undefined) return null;
      const month = await reminderDue(db, deps.today());
      if (!month) return null;
      await deps.tg.sendMessage(ownerChat, reminderText(month));
      await markReminded(db, month);
      log("month.reminded", { month });
      return month;
    },
  };
}
