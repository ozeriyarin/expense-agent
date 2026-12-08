import { CATEGORIES, isKnownLabel, type Taxonomy } from "../categorize/taxonomy.js";
import type { Db } from "../db/client.js";
import { budgetsFor, setBudget } from "../db/budgets.js";
import { HEBREW_MONTHS } from "../eval/truth.js";
import { compareMonth, lastClosedMonth } from "../insights/compare.js";
import { fullReport, money } from "../insights/text.js";
import { monthName } from "../month/reminder.js";
import type { Buttons, TelegramApi } from "../telegram/api.js";
import { INCOME, SAVINGS, type Ledger } from "./ledger.js";
import { clearState, getState, setState } from "./store.js";

/**
 * "תקציב" in the chat (spec v7): the report for a closed month, and setting a budget with ✓ / ✏️ / ✗.
 * Callback data starts with "T:"; nothing is saved without ✓.
 */

const DRAFT = "budget_draft";
const AWAIT = "await_budget_amount";
const WAIT_MINUTES = 30;
const NUMBER = /^\d+(?:\.\d{1,2})?$/;

interface Draft { category: string; subcategory: string | null; amount: number }

export interface BudgetMenuDeps {
  db: Db;
  tg: TelegramApi;
  taxonomy: Taxonomy;
  today: () => string;
  ledger?: Ledger;
  refreshLedger?: () => Promise<unknown>;
  log: (event: string, data: Record<string, unknown>) => void;
}

/** "תקציב", "תקציב נובמבר", "תקציב בנובמבר 2026": the month asked, null for the last closed one, undefined if not this command. */
export function budgetCommand(text: string, today: string): string | null | undefined {
  const m = /^תקציב(?:\s+(\S+)(?:\s+(\d{4}))?)?$/.exec(text.trim());
  if (!m) return undefined;
  if (!m[1]) return null;
  const index = HEBREW_MONTHS.indexOf(m[1].replace(/^ב/, ""));
  if (index < 0) return undefined;
  const mm = String(index + 1).padStart(2, "0");
  if (m[2]) return `${m[2]}-${mm}`;
  const year = Number(today.slice(0, 4));
  return `${year}-${mm}` <= today.slice(0, 7) ? `${year}-${mm}` : `${year - 1}-${mm}`;
}

export function budgetMenu(deps: BudgetMenuDeps) {
  const { db, tg } = deps;
  const buttons: Buttons = [[{ text: "✓ שמור", data: "T:ok" }, { text: "✏️ סכום", data: "T:ed" }, { text: "✗ בטל", data: "T:x" }]];
  const what = (d: Draft) => `${d.category === SAVINGS ? "יעד חיסכון" : "תקציב"} ${d.subcategory ? `${d.category} / ${d.subcategory}` : d.category}`;
  const draftText = (d: Draft) =>
    `${what(d)}: ${money(d.amount)} לחודש, מ${monthName(deps.today().slice(0, 7))} והלאה${d.amount === 0 ? " (כלומר בלי תקציב)" : ""}.\nלשמור?`;

  return {
    /** The full comparison for `month`, or for the last closed month when null. */
    async report(chatId: number, month: string | null): Promise<void> {
      await deps.refreshLedger?.();
      const ledger = deps.ledger ?? new Map();
      const current = deps.today().slice(0, 7);
      const target = month ?? lastClosedMonth(ledger, deps.today());
      if (!target) { await tg.sendMessage(chatId, "אין עדיין חודש סגור בגיליון להשוואה."); return; }
      if (target >= current || !ledger.has(target)) {
        await tg.sendMessage(chatId, `ל${monthName(target)} אין עדיין נתונים מלאים בגיליון. השוואה לתקציב יש רק לחודש שנסגר, כי הכרטיסים והבנק מגיעים אחרי סוף החודש.`);
        return;
      }
      await tg.sendMessage(chatId, fullReport(compareMonth(ledger, await budgetsFor(db, target), target)));
    },

    /** A budget from a message ("תקציב סופר 3000"): checked, then shown with ✓ / ✏️ / ✗. */
    async askSet(chatId: number, it: { category: string | null; subcategory: string | null; amount: number | null }): Promise<void> {
      if (it.category === INCOME) { await tg.sendMessage(chatId, "להכנסות אין תקציב. ההשוואה שלהן לחודש הקודם ולממוצע מופיעה ב\"תקציב\"."); return; }
      if (!it.category || !CATEGORIES.includes(it.category)) { await tg.sendMessage(chatId, "לאיזה בלוק? למשל \"תקציב סופר 3000\"."); return; }
      if (it.amount === null || !Number.isFinite(it.amount) || it.amount < 0) { await tg.sendMessage(chatId, "לא הבנתי את הסכום. למשל \"תקציב סופר 3000\"."); return; }
      const sub = it.subcategory?.trim() || null;
      if (sub && !isKnownLabel(deps.taxonomy, it.category, sub)) { await tg.sendMessage(chatId, `לא מצאתי את השורה "${sub}" ב${it.category}.`); return; }
      const draft: Draft = { category: it.category, subcategory: sub, amount: it.amount };
      await setState(db, chatId, DRAFT, draft);
      await tg.sendMessage(chatId, draftText(draft), buttons);
    },

    /** A bare number after ✏️ is the new amount; returns false when no amount was awaited or the text is not a number. */
    async onText(chatId: number, text: string): Promise<boolean> {
      if (!(await getState(db, chatId, AWAIT, WAIT_MINUTES))) return false;
      await clearState(db, chatId, AWAIT);
      const draft = await getState<Draft>(db, chatId, DRAFT, WAIT_MINUTES);
      if (!draft || !NUMBER.test(text)) return false;
      const next = { ...draft, amount: Number(text) };
      await setState(db, chatId, DRAFT, next);
      await tg.sendMessage(chatId, draftText(next), buttons);
      return true;
    },

    /** Taps whose data starts with "T:". */
    async onTap(user: string, chatId: number, msgId: number, a?: string): Promise<void> {
      const draft = await getState<Draft>(db, chatId, DRAFT, WAIT_MINUTES);
      if (!draft) { await tg.editMessage(chatId, msgId, "פג הזמן. שלח את התקציב שוב, למשל \"תקציב סופר 3000\"."); return; }
      if (a === "x") { await clearState(db, chatId, DRAFT); await tg.editMessage(chatId, msgId, "בוטל."); return; }
      if (a === "ed") { await setState(db, chatId, AWAIT, {}); await tg.sendMessage(chatId, "כתוב את הסכום החודשי, למשל 3000"); return; }
      if (a !== "ok") return;
      await setBudget(db, { ...draft, fromMonth: deps.today().slice(0, 7), createdBy: `telegram:${user}` });
      await clearState(db, chatId, DRAFT);
      deps.log("budget.set", { category: draft.category, label: draft.subcategory !== null, user });
      await tg.editMessage(chatId, msgId, `נשמר ✓ ${what(draft)}: ${money(draft.amount)} לחודש.`);
    },
  };
}
