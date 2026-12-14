import { isKnownLabel, labelForWords, type Taxonomy } from "../categorize/taxonomy.js";
import { CATEGORIES } from "../categorize/taxonomy.js";
import type { Core } from "../core/index.js";
import { speculate } from "../core/speculative.js";
import { GuardRejectedError } from "../core/types.js";
import type { Db } from "../db/client.js";
import { answerQuestion, answerWithLabel, canUndo, getQuestion, listOpenQuestions, undoAnswer } from "../db/questions.js";
import { optionText, questionMessage, questionMessages } from "./questions.js";
import { answerSlot } from "../month/slots.js";
import { addRule } from "../db/rules.js";
import { saveExtraLabel } from "../db/extra-labels.js";
import { rulesMenu } from "./rules-menu.js";
import { budgetCommand, budgetMenu, yearCommand } from "./budget-menu.js";
import { detailCommand, detailMenu } from "./detail-menu.js";
import { fromSlash, HELP_WORDS, helpText } from "./commands.js";
import { labelRows, STALE_LABEL } from "./menus.js";
import { monthName, previousMonth, saveUpload } from "../month/reminder.js";
import { periodName, shekels, signedShekels } from "../insights/style.js";
import type { Store } from "../store/index.js";
import type { Buttons, TelegramApi, TgCallbackQuery, TgMessage, TgUpdate } from "../telegram/api.js";
import { HEBREW_MONTHS } from "../eval/truth.js";
import { balanceOf, INCOME, monthsBetween, periodTotals, SAVINGS, sum, type Ledger, type PeriodTotals, type Terms, type Totals } from "./ledger.js";
import { chatRequest, guardRequest, rulesGuard, type ChatContext, type Intent } from "./prompt.js";
import {
  chatRowById, clearState, createPending, excludeChatRow, findCandidates, finishPending, getPending, getState, insertChatRow,
  recentChatRows, setCategory, setState, spending, takeState, updateChatRow, updatePending,
  type Candidate, type ChatRow, type ChatTxn,
} from "./store.js";

/** How long chat memory lasts: a follow-up question, and a typed amount after the ✏️ button. */
const FOLLOW_UP_MINUTES = 30;
const AWAIT_AMOUNT_MINUTES = 10;
const NUMBER = /^\d+(?:\.\d{1,2})?$/;

export interface ChatDeps {
  db: Db;
  core: Core;
  tg: TelegramApi;
  taxonomy: Taxonomy;
  /** Cached reference block: taxonomy and confirmed examples (categorize/prompt cachedBlock). */
  cached: string;
  /** Telegram user id -> name. Anyone else is ignored. */
  allowed: ReadonlyMap<number, string>;
  /** Today in Israel, YYYY-MM-DD. */
  today: () => string;
  /** Past months as the owner's workbook has them (chat/ledger). Missing: past months come from the DB only. */
  ledger?: Ledger;
  /** Each label's separate amounts per closed month, for "פירוט" (spec v9 P4). */
  terms?: Map<string, Terms>;
  /** Called before an answer that reads the ledger: re-reads the workbook if it changed (spec v6 D8). */
  refreshLedger?: () => Promise<unknown>;
  /** ✓ on a month's review copy (monthly flow): replaces the workbook and returns the reply text. */
  onApproveMonth?: (month: string, chatId: number) => Promise<string>;
  /** Exports sent in the chat are saved under `<month>/` in this store (milestone 6). Missing: files are refused. */
  exports?: Store;
  /** ▶ after the uploads: runs the month (import, questions, gate, review copy) and returns the reply text. */
  onRunMonth?: (month: string, chatId: number) => Promise<string>;
  /** 📗 taps on next year's file: "make", "ok" or "no"; returns the text the tapped message becomes. */
  onYear?: (op: string, year: number, chatId: number) => Promise<string>;
  /** The dashboard's address (spec v14 D3); missing on the PC bot, which has no page to open. */
  dashboardUrl?: string;
  log?: (event: string, data: Record<string, unknown>) => void;
}


/** Words of a message that say nothing about which row ("זה", "הוא", amounts). */
const FIX_STOP = new Set(["זה", "הזה", "הזאת", "זאת", "הוא", "היא", "את", "של", "עם", "על", "לא", "היה", "צריך", "להיות", "בעצם", "תתקן", "תקן", "שנה", "אתמול", "היום", "שקל", "שקלים", "ש\"ח"]);
const words = (s: string) => s.split(/[^\p{L}"]+/u).filter((w) => w.length >= 2 && !FIX_STOP.has(w));
/** "הקפה" fits "קפה": a one-letter prefix (ה ו ב ל מ ש) may be dropped. */
const sameWord = (w: string, d: string) => w === d || (w.length > 2 && "הובלמש".includes(w[0]!) && w.slice(1) === d);

/** Recent chat rows whose description shares a word with the message, newest first (spec v11 S1). */
export function fittingRows<T extends { description: string }>(text: string, recent: readonly T[]): T[] {
  const said = words(text);
  return recent.filter((r) => words(r.description).some((d) => said.some((w) => sameWord(w, d))));
}

const money = (n: number) => `${n.toLocaleString("he-IL", { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ₪`;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const BLOCK_AMOUNT = /^(\D+?)\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?\s*(?:₪|ש["״]ח|שקלים|שקל)?$/;
/** The two answers to "expense or budget?"; income reads as money in or the expected income (spec v7d D7). */
const kindWords = (category: string) => category === INCOME
  ? { question: "הכנסה או הכנסה צפויה?", plain: "🧾 הכנסה", budget: "🎯 הכנסה צפויה", notBudget: "לא הכנסה צפויה" }
  : { question: "הוצאה או תקציב?", plain: "🧾 הוצאה", budget: "🎯 תקציב", notBudget: "לא תקציב" };

/** Israel's calendar date, whatever the server's time zone. */
export function israelToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function createChat(deps: ChatDeps) {
  const log = deps.log ?? (() => {});
  const rules = rulesMenu(deps);
  const budget = budgetMenu({ ...deps, log });
  const detail = detailMenu({ ...deps, log });

  const rowText = (r: ChatRow) =>
    `${r.description} ${money(r.amount)}${r.direction === "in" ? " (הכנסה)" : ""} → ${r.category} / ${r.subcategory}, ${r.date}`;
  const confirmButtons = (id: number): Buttons => [[{ text: "✓ שמור", data: `c:${id}` }, { text: "שנה", data: `e:${id}` }, { text: "✗ בטל", data: `x:${id}` }]];
  /** Under a saved chat row: keyed by the transaction id, no model call. */
  const savedButtons = (txnId: number): Buttons => [[{ text: "✏️ סכום", data: `A:${txnId}` }, { text: "🗑 הסר", data: `D:${txnId}` }]];
  const txnText = (t: ChatTxn) => `${t.description} ${money(Math.abs(t.amount))}${t.amount < 0 ? " (הכנסה)" : ""} → ${t.category} / ${t.subcategory}, ${t.date}`;
  const categoryButtons = (id: number): Buttons => {
    const rows: Buttons = [];
    CATEGORIES.forEach((c, i) => { if (i % 2 === 0) rows.push([]); rows.at(-1)!.push({ text: c, data: `k:${id}:${i}` }); });
    return rows;
  };
  const labelButtons = (id: number, category: string): Buttons => labelRows(deps.taxonomy[category], (i) => `l:${id}:${i}`);

  async function sendQuestions(chatId: number): Promise<void> {
    const messages = await questionMessages(deps.db);
    if (messages.length === 0) { await deps.tg.sendMessage(chatId, "אין שאלות פתוחות."); return; }
    for (const m of messages) await deps.tg.sendMessage(chatId, m.text, m.buttons);
  }
  /** The block and label menus for "אחר" on a category question (`Q:` block, `P:` label). */
  const questionBlocks = (qid: number): Buttons => {
    const rows: Buttons = [];
    CATEGORIES.forEach((c, i) => { if (i % 2 === 0) rows.push([]); rows.at(-1)!.push({ text: c, data: `Q:${qid}:${i}` }); });
    rows.push([{ text: "↩ חזרה", data: `B:${qid}` }]);
    return rows;
  };
  /** Under a category answer: undo reopens the question (and the merchant's rows it filed). */
  const undoButton = (qid: number): Buttons => [[{ text: "↩ ביטול", data: `U:${qid}` }]];
  const questionLabels = (qid: number, blockIndex: number): Buttons => {
    const rows = labelRows(deps.taxonomy[CATEGORIES[blockIndex]!], (i) => `P:${qid}:${blockIndex}:${i}`);
    rows.push([{ text: "➕ שורה חדשה", data: `N:${qid}:${blockIndex}` }, { text: "↩ חזרה", data: `O:${qid}` }]);
    return rows;
  };

  async function onAddRow(chatId: number, user: string, it: Intent): Promise<void> {
    if (it.amount === null || !(it.amount > 0)) { await deps.tg.sendMessage(chatId, "לא הבנתי את הסכום. נסה למשל \"קפה 18\"."); return; }
    const today = deps.today();
    const date = it.date && ISO.test(it.date) && it.date <= today ? it.date : today;
    const row: ChatRow = {
      date, amount: it.amount, direction: it.direction ?? "out", description: (it.description ?? "").trim() || "הוצאה",
      method: it.method ?? "cash", category: it.category ?? "", subcategory: (it.subcategory ?? "").trim(),
    };
    const id = await createPending(deps.db, chatId, user, "add_row", row);
    if (!isKnownLabel(deps.taxonomy, row.category, row.subcategory)) {
      await deps.tg.sendMessage(chatId, `${row.description} ${money(row.amount)}, ${row.date}\nלאיזה בלוק זה שייך?`, categoryButtons(id));
      return;
    }
    await deps.tg.sendMessage(chatId, rowText(row), confirmButtons(id));
  }

  interface CorrectionPayload { category: string; subcategory: string; candidates: Candidate[]; chosen: number | null }

  async function onCorrection(chatId: number, user: string, it: Intent): Promise<void> {
    if (!it.category || !isKnownLabel(deps.taxonomy, it.category, (it.subcategory ?? "").trim())) {
      await deps.tg.sendMessage(chatId, "לא זיהיתי לאיזו שורה בגיליון להעביר. כתוב למשל \"ה-75 מאתמול זה מאפיה\".");
      return;
    }
    const candidates = await findCandidates(deps.db, { amount: it.amount, words: it.merchantWords, date: it.date && ISO.test(it.date) ? it.date : null }, deps.today());
    if (candidates.length === 0) { await deps.tg.sendMessage(chatId, "לא מצאתי שורה כזאת בחודשים שעוד לא נסגרו."); return; }
    const payload: CorrectionPayload = { category: it.category, subcategory: (it.subcategory ?? "").trim(), candidates, chosen: candidates.length === 1 ? 0 : null };
    const id = await createPending(deps.db, chatId, user, "correction", payload);
    if (payload.chosen === null) {
      const page = pickPage(id, candidates, 0);
      await deps.tg.sendMessage(chatId, page.text, page.buttons);
      return;
    }
    await askScope(chatId, id, payload);
  }

  /** Six rows a page, newest first, "📋 עוד" for the next six (spec v11 S3); 🔒 marks a closed month. */
  const PAGE = 6;
  function pickPage(id: number, candidates: Candidate[], page: number): { text: string; buttons: Buttons } {
    const rows = candidates.slice(page * PAGE, page * PAGE + PAGE).map((c, i) => [{
      text: `${c.closed ? "🔒 " : ""}${c.date} · ${c.merchant} · ${money(c.amount)}`, data: `r:${id}:${page * PAGE + i}`,
    }]);
    const more = candidates.length > (page + 1) * PAGE ? [[{ text: `📋 עוד (${candidates.length - (page + 1) * PAGE})`, data: `r:${id}:p${page + 1}` }]] : [];
    return { text: "לאיזו שורה התכוונת?", buttons: [...rows, ...more] };
  }

  async function askScope(chatId: number, id: number, p: CorrectionPayload, messageId?: number): Promise<void> {
    const c = p.candidates[p.chosen!]!;
    if (c.closed) {
      await finishPending(deps.db, id);
      const text = `${c.date} · ${c.merchant} · ${money(c.amount)}\n${monthName(c.date.slice(0, 7))} כבר נסגר והגיליון הוחלף: את השורה הזאת מתקנים בגיליון עצמו.`;
      if (messageId) await deps.tg.editMessage(chatId, messageId, text);
      else await deps.tg.sendMessage(chatId, text);
      return;
    }
    const text = `${c.date} · ${c.merchant} · ${money(c.amount)}\n→ ${p.category} / ${p.subcategory}\nעל מה זה חל?`;
    const buttons: Buttons = [
      [{ text: "רק השורה הזאת", data: `s:${id}:row` }],
      [{ text: "כל העסקאות בבית העסק", data: `s:${id}:merchant` }],
      [{ text: "בית העסק בסכום הזה", data: `s:${id}:amount` }],
      [{ text: "✗ בטל", data: `x:${id}` }],
    ];
    if (messageId) await deps.tg.editMessage(chatId, messageId, text, buttons);
    else await deps.tg.sendMessage(chatId, text, buttons);
  }

  interface FixPayload { txnId: number; amount: number | null; date: string | null }
  /** The "fix" message as the model read it, kept until the owner taps the row it meant (spec v11 S1). */
  interface FixPickPayload { intent: Intent; text: string; ids: number[] }

  /** "הקפה זה 22": change a recent chat row. Shows the change and writes only on the ✓ tap. */
  async function onFix(chatId: number, user: string, it: Intent, recent: ChatTxn[], text: string, picked = false): Promise<void> {
    // Two recent rows the words fit ("two coffees this week"): ask which one before anything (spec v11 S1).
    const fits = picked ? [] : fittingRows(text, recent);
    if (fits.length > 1) {
      const id = await createPending(deps.db, chatId, user, "fix_pick", { intent: it, text, ids: fits.map((r) => r.id) } satisfies FixPickPayload);
      await deps.tg.sendMessage(chatId, "איזו שורה?", fits.map((r, i) => [{ text: `${r.date.slice(8, 10)}.${r.date.slice(5, 7)} · ${r.description} · ${money(Math.abs(r.amount))}`, data: `f:${id}:${i}` }]));
      return;
    }
    const row = recent.find((r) => r.id === it.rowId) ?? (recent.length === 1 ? recent[0] : undefined);
    const today = deps.today();
    // Safety net: a "fix" that changes nothing may be a new expense the model mistook for a fix. Offer it as one.
    const newRowButton = async (): Promise<Buttons> => {
      const amount = it.amount ?? (row ? Math.abs(row.amount) : null);
      if (amount === null || !(amount > 0)) return [];
      const fresh: ChatRow = {
        date: it.date && ISO.test(it.date) && it.date <= today ? it.date : today, amount, direction: row && row.amount < 0 ? "in" : "out",
        description: it.description?.trim() || text.replace(/[\d.,₪]+/g, " ").replace(/\s+/g, " ").trim() || row?.description || "הוצאה",
        method: "cash", category: row?.category ?? it.category ?? "", subcategory: row?.subcategory ?? (it.subcategory ?? "").trim(),
      };
      return [[{ text: "➕ זו הוצאה חדשה", data: `n:${await createPending(deps.db, chatId, user, "add_row", fresh)}` }]];
    };
    if (!row) { await deps.tg.sendMessage(chatId, "לא מצאתי שורה שהוספת לאחרונה לתקן. אפשר גם ללחוץ ✏️ מתחת לשורה.", await newRowButton()); return; }
    const amount = it.amount !== null && it.amount > 0 && it.amount !== Math.abs(row.amount) ? it.amount : null;
    const date = it.date && ISO.test(it.date) && it.date <= today && it.date !== row.date ? it.date : null;
    if (amount === null && date === null) {
      await deps.tg.sendMessage(chatId, `${txnText(row)}\nמה לשנות? למשל "${row.description} זה 22". אם זו הוצאה חדשה, לחץ ➕.`, [...(await newRowButton()), ...savedButtons(row.id)]);
      return;
    }
    const payload: FixPayload = { txnId: row.id, amount, date };
    const id = await createPending(deps.db, chatId, user, "fix", payload);
    const change = [amount !== null && `${money(Math.abs(row.amount))} → ${money(amount)}`, date && `${row.date} → ${date}`].filter(Boolean).join(", ");
    await deps.tg.sendMessage(chatId, `${row.description}: ${change}\nלעדכן?`, [[{ text: "✓ עדכן", data: `u:${id}` }, { text: "✗ בטל", data: `x:${id}` }]]);
  }

  /** "ינואר–אפריל 2026, אוקטובר 2026": consecutive months collapse into ranges. */
  const monthList = (months: string[]): string => {
    const name = (m: string) => `${HEBREW_MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
    const runs: string[][] = [];
    for (const m of months) {
      const last = runs.at(-1)?.at(-1);
      const next = last && monthsBetween(`${last}-01`, `${m}-01`).length === 2;
      if (next) runs.at(-1)!.push(m); else runs.push([m]);
    }
    return runs.map((r) => (r.length === 1 ? name(r[0]!) : `${HEBREW_MONTHS[Number(r[0]!.slice(5, 7)) - 1]}–${name(r.at(-1)!)}`)).join(", ");
  };
  const coverage = (p: PeriodTotals): string => {
    const missing = p.months.filter((m) => m.source === "missing").map((m) => m.month);
    return missing.length ? `\n(אין עדיין נתונים ל: ${monthList(missing)})` : "";
  };
  const lines = (entries: Array<[string, number]>, limit = 6) =>
    entries.filter(([, v]) => Math.round(v) !== 0).sort((a, b) => b[1] - a[1]).slice(0, limit).map(([l, v]) => `• ${l}: ${shekels(v)}`).join("\n");
  // Months in calendar order, not by amount (spec v7c R5).
  const perMonthLines = (p: PeriodTotals, pick: (t: Totals) => number) =>
    p.perMonth.size > 1 ? [...p.perMonth].sort(([a], [b]) => a.localeCompare(b)).map(([m, t]) => `• ${monthList([m])}: ${shekels(pick(t))}`).join("\n") : "";

  async function onQuery(chatId: number, asked: Intent): Promise<void> {
    // Safety net: "סופר" read as a business name is really the sheet line "קניות בסופר" when exactly one line contains it.
    const line = asked.intent === "spending_query" && asked.merchantWords && !asked.subcategory?.trim()
      ? labelForWords(deps.taxonomy, asked.category, asked.merchantWords) : null;
    const it: Intent = line ? { ...asked, ...line, merchantWords: null } : asked;
    if (!it.from || !it.to || !ISO.test(it.from) || !ISO.test(it.to)) { await deps.tg.sendMessage(chatId, "על איזו תקופה? למשל \"בנובמבר\"."); return; }
    const sub = it.subcategory?.trim() || null;
    await setState(deps.db, chatId, "last_query", { intent: it.intent, from: it.from, to: it.to, category: it.category, subcategory: sub, merchantWords: it.merchantWords });
    // "מסעדות · נובמבר 2026: 651 ₪" (spec v7c R5): what, then the period in words, then whole shekels.
    const head = periodName(it.from, it.to);
    const answer = (what: string, total: string, rest = "") => `${what} · ${head}: ${total}${rest}`;

    // Merchant words need single rows, which only the DB has (the workbook holds totals per label).
    if (it.merchantWords && it.intent === "spending_query") {
      const s = await spending(deps.db, { from: it.from, to: it.to, category: it.category, subcategory: sub, merchantWords: it.merchantWords });
      const what = sub ?? it.merchantWords;
      if (s.rows === 0) { await deps.tg.sendMessage(chatId, `${what} · ${head}: לא מצאתי שורות מסווגות. פירוט לפי בית עסק יש רק לחודשים שיובאו ממסמכי הבנק והאשראי.`); return; }
      await deps.tg.sendMessage(chatId, answer(what, shekels(s.total), ` (${s.rows} שורות)\n${s.top.map((t) => `• ${t.label}: ${shekels(t.total)}`).join("\n")}`));
      return;
    }

    await deps.refreshLedger?.();
    const p = await periodTotals(deps.db, deps.ledger ?? new Map(), it.from, it.to, deps.today());
    if (p.perMonth.size === 0) { await deps.tg.sendMessage(chatId, `${head}: אין עדיין נתונים לתקופה הזאת.`); return; }

    if (it.intent === "balance_query") {
      const b = balanceOf(p.totals);
      const months = perMonthLines(p, (t) => balanceOf(t).balance);
      const total = `${signedShekels(b.balance)} ${b.balance < 0 ? "🔴" : "🟢"}`;
      await deps.tg.sendMessage(chatId, answer("מאזן", total, `\nהכנסות ${shekels(b.income)} · חסכונות ${shekels(b.savings)} 🟠 · הוצאות ${shekels(b.expenses)}${months ? `\n${months}` : ""}${coverage(p)}`));
      return;
    }
    if (it.intent === "income_query") {
      const income = p.totals[INCOME] ?? {};
      const total = sub ? income[sub] ?? 0 : sum(income);
      const detail = perMonthLines(p, (t) => (sub ? t[INCOME]?.[sub] ?? 0 : sum(t[INCOME]))) || (sub ? "" : lines(Object.entries(income)));
      const insight = await budget.lineFor(it.from, it.to, INCOME, sub, (t) => (sub ? t[INCOME]?.[sub] ?? 0 : sum(t[INCOME])));
      await deps.tg.sendMessage(chatId, answer(sub ?? "הכנסות", shekels(total), `${detail ? `\n${detail}` : ""}${insight}${coverage(p)}`));
      return;
    }
    if (it.intent === "savings_query") {
      const total = sum(p.totals[SAVINGS]);
      const detail = perMonthLines(p, (t) => sum(t[SAVINGS])) || lines(Object.entries(p.totals[SAVINGS] ?? {}));
      const insight = await budget.lineFor(it.from, it.to, SAVINGS, null, (t) => sum(t[SAVINGS]));
      await deps.tg.sendMessage(chatId, answer("חסכונות 🟠", shekels(total), `${detail ? `\n${detail}` : ""}${insight}${coverage(p)}`));
      return;
    }

    // Spending: one label, one block, or all expenses (income and savings are not spending).
    const category = it.category ?? (sub ? Object.keys(p.totals).find((c) => sub in (p.totals[c] ?? {})) ?? null : null);
    let total: number;
    let detail: string;
    if (category && sub) {
      total = p.totals[category]?.[sub] ?? 0;
      detail = perMonthLines(p, (t) => t[category]?.[sub] ?? 0);
    } else if (category) {
      total = sum(p.totals[category]);
      detail = lines(Object.entries(p.totals[category] ?? {}));
    } else {
      const b = balanceOf(p.totals);
      total = b.expenses;
      detail = lines(Object.entries(p.totals).filter(([c]) => c !== INCOME && c !== SAVINGS).map(([c, l]) => [c, sum(l)] as [string, number]));
    }
    const what = sub ?? category ?? "כל ההוצאות";
    const pick = (t: Totals) => (category && sub ? t[category]?.[sub] ?? 0 : category ? sum(t[category]) : balanceOf(t).expenses);
    const insight = await budget.lineFor(it.from, it.to, category, sub, pick);
    await deps.tg.sendMessage(chatId, answer(what, shekels(total), `${detail ? `\n${detail}` : ""}${insight}${coverage(p)}`));
  }

  /** A month's export sent as a file: saved for the month that just ended, then ▶ runs it. */
  async function onUpload(chatId: number, user: string, doc: NonNullable<TgMessage["document"]>): Promise<void> {
    if (!deps.exports) { await deps.tg.sendMessage(chatId, "קבלת קבצים לא מחוברת בבוט הזה."); return; }
    const month = previousMonth(deps.today());
    const result = await saveUpload(deps.exports, month, doc.file_name ?? "export.xlsx", await deps.tg.downloadFile(doc.file_id));
    if ("refused" in result) { await deps.tg.sendMessage(chatId, result.refused); return; }
    log("month.upload", { month, user, count: result.count }); // never the file name or its content
    await deps.tg.sendMessage(chatId, `קיבלתי ✓ ${result.saved}
${result.count} קבצים ל${monthName(month)}. שלחו את הבאים, או ▶ כשסיימתם.`,
      [[{ text: `▶ הרץ את ${monthName(month)}`, data: `M:${month}:run` }]]);
  }

  async function onMessage(m: TgMessage): Promise<void> {
    const user = m.from ? deps.allowed.get(m.from.id) : undefined;
    if (!user) { log("chat.ignored", { from: m.from?.id ?? null }); return; }
    const chatId = m.chat.id;
    if (m.document) { await onUpload(chatId, user, m.document); return; }
    const year = deps.today().slice(0, 4);
    const raw = (m.text ?? "").trim();
    if (HELP_WORDS.test(raw)) { await deps.tg.sendMessage(chatId, helpText(year)); return; }
    // "/" menu commands stand for their Hebrew words (spec v9 H2); "/detail" alone needs a name.
    const text = fromSlash(raw, year);
    if (text === null) { await deps.tg.sendMessage(chatId, "כתבו \"פירוט\" ואחריו שורה או בלוק, ואפשר גם חודש: \"פירוט מסעדות נובמבר\"."); return; }
    if (text === "שאלות" || text === "/questions") { await sendQuestions(chatId); return; }
    if (/^ה?דשבורד(?:[?!.]*$|\s)/.test(text.trim())) {
      if (deps.dashboardUrl) await deps.tg.sendAppButton(chatId, "📊 הדשבורד: השנה, החודש, התקציב והמגמות.", "📊 פתיחה", deps.dashboardUrl);
      else await deps.tg.sendMessage(chatId, "הדשבורד נפתח רק מהבוט בענן.");
      return;
    }
    if (text === "חוק חדש" || text === "/newrule") { await rules.askPattern(chatId); return; }
    const rulesCmd = /^(?:חוקים|\/rules)(?:\s+(.+))?$/.exec(text);
    if (rulesCmd) { await rules.list(chatId, (rulesCmd[1] ?? "").trim()); return; }
    if (/^ה?תקציבים[?!.]*$/.test(text.trim())) { await budget.list(chatId); return; }
    const budgetMonth = budgetCommand(text, deps.today());
    if (budgetMonth !== undefined) { await budget.report(chatId, budgetMonth); return; }
    const compareYear = yearCommand(text);
    if (compareYear !== undefined) { await budget.yearCompare(chatId, compareYear); return; }
    const detailAsk = detailCommand(text, deps.today());
    if (detailAsk) { await detail.ask(chatId, detailAsk); return; }
    const blocked = rulesGuard(text);
    if (blocked) { log("chat.rules_guard", { reason: blocked }); await deps.tg.sendMessage(chatId, "אני לא יכול לקבל את ההודעה הזאת (אל תשלחו מספרי כרטיס או חשבון)."); return; }

    // After "חוק חדש", the next text is the merchant name: no model call.
    if (await rules.onText(chatId, text)) return;
    // After ✏️ on a budget, a bare number is the new amount: no model call.
    if (await budget.onText(chatId, text)) return;

    // After ➕ שורה חדשה on a question, the next text is the new label's name: no model call.
    const newLabel = await getState<{ questionId: number; category: string }>(deps.db, chatId, "await_label", AWAIT_AMOUNT_MINUTES);
    if (newLabel) {
      await clearState(deps.db, chatId, "await_label");
      const name = text.replace(/\s+/g, " ").trim();
      if (name.length < 2 || name.length > 30 || /^\d+$/.test(name) || name.includes("/")) {
        await deps.tg.sendMessage(chatId, "שם השורה צריך להיות 2 עד 30 תווים, בלי /. שלח \"שאלות\" ונסה שוב.");
        return;
      }
      const labels = (deps.taxonomy[newLabel.category] ??= []);
      const existing = labels.find((l) => l === name);
      try { await answerWithLabel(deps.db, newLabel.questionId, newLabel.category, name, `telegram:${user}`); }
      catch { await deps.tg.sendMessage(chatId, "השאלה הזאת כבר נענתה."); return; }
      // Offered in the menus from now on, also after a restart (stored); the sheet gets the row when the month closes.
      if (!existing) {
        labels.push(name);
        await saveExtraLabel(deps.db, newLabel.questionId, newLabel.category, name, `telegram:${user}`);
      }
      log("chat.new_label", { category: newLabel.category, user });
      await deps.tg.sendMessage(chatId, `נענתה: ${newLabel.category} / ${name} ✓${existing ? "" : "\nשורה חדשה: תתווסף לגיליון בסגירת החודש."}`, undoButton(newLabel.questionId));
      return;
    }

    // After the ✏️ button, a bare number is the new amount: no model call. Anything else drops the wait.
    const awaiting = await getState<{ txnId: number }>(deps.db, chatId, "await_amount", AWAIT_AMOUNT_MINUTES);
    if (awaiting) {
      await clearState(deps.db, chatId, "await_amount");
      const row = await chatRowById(deps.db, awaiting.txnId);
      if (row && NUMBER.test(text) && Number(text) > 0) {
        await updateChatRow(deps.db, row.id, { amount: Number(text) });
        log("chat.amount_edit", { txnId: row.id, user });
        await deps.tg.sendMessage(chatId, `${txnText({ ...row, amount: row.amount < 0 ? -Number(text) : Number(text) })}\nעודכן ✓`, savedButtons(row.id));
        return;
      }
    }

    // A whole block's name and an amount ("דיור 7200") may be an expense or a budget: ask, no model call (spec v7d D7).
    const bare = BLOCK_AMOUNT.exec(text);
    if (bare && CATEGORIES.includes(bare[1]!.trim())) {
      const category = bare[1]!.trim();
      const amount = Number(`${bare[2]!.replace(/,/g, "")}${bare[3] ?? ""}`);
      const id = Date.now().toString(36);
      const words = kindWords(category);
      await setState(deps.db, chatId, "await_kind", { id, text, category, amount });
      log("chat.kind_asked", { user });
      await deps.tg.sendMessage(chatId, `${category} ${money(amount)}: ${words.question}`,
        [[{ text: words.plain, data: `K:e:${id}` }, { text: words.budget, data: `K:b:${id}` }]]);
      return;
    }
    await parseAndReply(chatId, user, text);
  }

  /** The model reads the message (guard and parse side by side), then the reply for its intent. */
  async function parseAndReply(chatId: number, user: string, text: string): Promise<void> {
    const started = Date.now();
    const recent = await recentChatRows(deps.db, user);
    const context: ChatContext = {
      recent: recent.map((r) => ({ id: r.id, date: r.date, description: r.description, amount: r.amount, subcategory: r.subcategory })),
      previous: await getState(deps.db, chatId, "last_query", FOLLOW_UP_MINUTES),
    };
    let intent: Intent;
    const ms = { guard: 0, parse: 0 };
    try {
      intent = await speculate({
        guard: async (signal) => {
          const t = Date.now();
          const g = await deps.core.call("guard", guardRequest(text), signal);
          ms.guard = Date.now() - t;
          return g.output.ok ? { ok: true } : { ok: false, reason: g.output.reason };
        },
        main: async (signal) => {
          const t = Date.now();
          const out = (await deps.core.call("chat", chatRequest(deps.cached, text, deps.today(), context), signal)).output;
          ms.parse = Date.now() - t;
          return out;
        },
      });
      log("chat.parsed", { intent: intent.intent, ms: Date.now() - started, guardMs: ms.guard, parseMs: ms.parse });
    } catch (error) {
      if (error instanceof GuardRejectedError) { log("chat.llm_guard", { reason: error.reason }); await deps.tg.sendMessage(chatId, "זה לא משהו שאני יכול לעזור בו. כתוב \"עזרה\"."); return; }
      log("chat.error", { message: error instanceof Error ? error.message : String(error) });
      await deps.tg.sendMessage(chatId, "משהו השתבש, נסה שוב בעוד רגע.");
      return;
    }
    const replyStarted = Date.now();
    if (intent.intent === "add_row") await onAddRow(chatId, user, intent);
    else if (intent.intent === "fix") await onFix(chatId, user, intent, recent, text);
    else if (intent.intent === "correction") await onCorrection(chatId, user, intent);
    else if (["spending_query", "income_query", "balance_query", "savings_query"].includes(intent.intent)) await onQuery(chatId, intent);
    else if (intent.intent === "budget_set") await budget.askSet(chatId, intent);
    else if (intent.intent === "budget_query") {
      const ok = intent.from && intent.to && ISO.test(intent.from) && ISO.test(intent.to);
      // Saved like a spending question, so "ובספטמבר?" right after keeps the budget topic.
      if (ok) await setState(deps.db, chatId, "last_query", { intent: intent.intent, from: intent.from, to: intent.to, category: null, subcategory: null, merchantWords: null });
      await budget.report(chatId, ok ? intent.from!.slice(0, 7) : null);
    }
    else await deps.tg.sendMessage(chatId, helpText(deps.today().slice(0, 4)));
    log("chat.replied", { intent: intent.intent, replyMs: Date.now() - replyStarted, totalMs: Date.now() - started });
  }

  async function onCallback(q: TgCallbackQuery): Promise<void> {
    const user = deps.allowed.get(q.from.id);
    if (!user || !q.message || !q.data) { log("chat.ignored", { from: q.from.id }); return; }
    const chatId = q.message.chat.id;
    const msgId = q.message.message_id;
    const [op, a, b, c] = q.data.split(":");
    const started = Date.now();
    await deps.tg.answerCallback(q.id);
    try { await onTap(user, chatId, msgId, op, a, b, c); }
    finally { log("chat.tap", { op, ms: Date.now() - started }); }
  }

  async function onTap(user: string, chatId: number, msgId: number, op?: string, a?: string, b?: string, c?: string): Promise<void> {
    if (op === "R") { await rules.onTap(user, chatId, msgId, a, b, c); return; }
    if (op === "T") { await budget.onTap(user, chatId, msgId, a, b); return; }
    if (op === "G") { await detail.onTap(chatId, msgId, a); return; }
    if (op === "K") {
      const asked = await takeState<{ text: string; category: string; amount: number }>(deps.db, chatId, "await_kind", b ?? "", AWAIT_AMOUNT_MINUTES);
      if (!asked) { await deps.tg.editMessage(chatId, msgId, "השאלה הזאת כבר לא פתוחה. שלח את ההודעה שוב."); return; }
      const words = kindWords(asked.category);
      if (a === "b") {
        await deps.tg.editMessage(chatId, msgId, `${asked.category} ${money(asked.amount)}: ${words.budget}`);
        await budget.askSet(chatId, { category: asked.category, subcategory: null, amount: asked.amount });
      } else {
        await deps.tg.editMessage(chatId, msgId, `${asked.category} ${money(asked.amount)}: ${words.notBudget} 🧾`);
        await parseAndReply(chatId, user, asked.text);
      }
      return;
    }
    if (op === "A" || op === "D") {
      const row = await chatRowById(deps.db, Number(a));
      if (!row) { await deps.tg.editMessage(chatId, msgId, "השורה הזאת כבר הוסרה."); return; }
      if (op === "D") {
        await excludeChatRow(deps.db, row.id, user);
        await deps.tg.editMessage(chatId, msgId, `${txnText(row)}\nהוסר 🗑`);
        return;
      }
      await setState(deps.db, chatId, "await_amount", { txnId: row.id });
      await deps.tg.sendMessage(chatId, `${row.description}: כתוב את הסכום הנכון, למשל 22`);
      return;
    }

    if (op === "q") {
      const open = await listOpenQuestions(deps.db);
      const question = open.find((x) => x.id === Number(a));
      const answer = question?.options[Number(b)];
      if (!question || answer === undefined) { await deps.tg.editMessage(chatId, msgId, "השאלה הזאת כבר נענתה."); return; }
      // "אחר" on a category question opens the menus, so the answer always ends in a label.
      if (answer === "other" && question.type === "category") { await deps.tg.editMessage(chatId, msgId, "לאיזה בלוק?", questionBlocks(question.id)); return; }
      await answerQuestion(deps.db, question.id, answer, `telegram:${user}`);
      await deps.tg.editMessage(chatId, msgId, `נענתה: ${optionText(answer)} ✓`, (await canUndo(deps.db, question.id)) ? undoButton(question.id) : undefined);
      return;
    }
    // Leaving ➕ by any back button: the next text is a normal message again, not a row name.
    if (op === "B" || op === "U" || op === "O") await clearState(deps.db, chatId, "await_label");
    if (op === "B" || op === "U") {
      if (op === "U") {
        const undone = await undoAnswer(deps.db, Number(a));
        if (undone === "month_closed") { await deps.tg.editMessage(chatId, msgId, "החודש כבר נסגר והגיליון הוחלף, אי אפשר לבטל מכאן."); return; }
        if (undone === "no_undo") { await deps.tg.editMessage(chatId, msgId, "לתשובה הזאת אין ביטול מכאן (נענתה לפני שנשמר המצב הקודם)."); return; }
        if (undone === "undone") log("chat.answer_undone", { questionId: Number(a), user });
      }
      // Back to the question itself (from the block menu, or after an undo).
      const question = await getQuestion(deps.db, Number(a));
      const open = question ? (await listOpenQuestions(deps.db)).some((x) => x.id === question.id) : false;
      if (!question || !open) { await deps.tg.editMessage(chatId, msgId, "השאלה הזאת כבר נענתה."); return; }
      const m = await questionMessage(deps.db, question);
      await deps.tg.editMessage(chatId, msgId, m.text, m.buttons);
      return;
    }
    if (op === "O") { await deps.tg.editMessage(chatId, msgId, "לאיזה בלוק?", questionBlocks(Number(a))); return; }
    if (op === "S") {
      // A full block in the month sheet: the owner picks the row to give up or to add to (month/slots.ts).
      const reply = await answerSlot(deps.db, Number(a), Number(b));
      await deps.tg.editMessage(chatId, msgId, reply ?? "השאלה הזאת כבר נענתה.");
      if (reply) log("month.slot_answered", { slotId: Number(a), user });
      return;
    }
    if (op === "Q") { await deps.tg.editMessage(chatId, msgId, `${CATEGORIES[Number(b)] ?? ""}: בחר שורה`, questionLabels(Number(a), Number(b))); return; }
    if (op === "N") {
      const category = CATEGORIES[Number(b)];
      if (!category) return;
      await setState(deps.db, chatId, "await_label", { questionId: Number(a), category });
      // The menu message keeps a back button; the name is typed straight into a reply box (decision 2026-12-06).
      await deps.tg.editMessage(chatId, msgId, `${category}: ➕ שורה חדשה`, [[{ text: "↩ חזרה", data: `O:${a}` }]]);
      await deps.tg.sendPrompt(chatId, `שם השורה החדשה ב${category}:`, "למשל השכרת רכב");
      return;
    }
    if (op === "P") {
      const category = CATEGORIES[Number(b)];
      const label = category ? deps.taxonomy[category]?.[Number(c)] : undefined;
      if (!category) return;
      if (!label) { await deps.tg.editMessage(chatId, msgId, STALE_LABEL, questionLabels(Number(a), Number(b))); return; }
      try { await answerWithLabel(deps.db, Number(a), category, label, `telegram:${user}`); }
      catch { await deps.tg.editMessage(chatId, msgId, "השאלה הזאת כבר נענתה."); return; }
      await deps.tg.editMessage(chatId, msgId, `נענתה: ${category} / ${label} ✓`, undoButton(Number(a)));
      return;
    }
    if (op === "M" && b === "run") {
      if (!deps.onRunMonth) { await deps.tg.editMessage(chatId, msgId, "הרצת חודש לא מחוברת בבוט הזה."); return; }
      await deps.tg.editMessage(chatId, msgId, `מריץ את ${monthName(String(a))}…`);
      await deps.tg.sendMessage(chatId, await deps.onRunMonth(String(a), chatId));
      return;
    }
    if (op === "Y") {
      // 📗 next year's file (spec v8 Y2, Y5): make → review copy as a file, ok → saved, no → nothing.
      const reply = deps.onYear ? await deps.onYear(String(b), Number(a), chatId) : "יצירת שנה לא מחוברת בבוט הזה.";
      await deps.tg.editMessage(chatId, msgId, reply);
      return;
    }
    if (op === "M") {
      if (b !== "ok") { await deps.tg.editMessage(chatId, msgId, "לא הוחלף. אפשר להריץ שוב את החודש אחרי תיקון."); return; }
      const reply = deps.onApproveMonth ? await deps.onApproveMonth(String(a), chatId) : "אישור חודש לא מחובר בבוט הזה.";
      await deps.tg.editMessage(chatId, msgId, reply);
      return;
    }

    const id = Number(a);
    const p = await getPending(deps.db, id);
    if (!p || p.done) { await deps.tg.editMessage(chatId, msgId, "כבר טופל."); return; }

    if (op === "x") { await finishPending(deps.db, id); await deps.tg.editMessage(chatId, msgId, "בוטל."); return; }

    if (p.kind === "add_row") {
      const row = p.payload as unknown as ChatRow;
      if (op === "c") {
        if (!isKnownLabel(deps.taxonomy, row.category, row.subcategory)) { await deps.tg.editMessage(chatId, msgId, "בחר בלוק:", categoryButtons(id)); return; }
        const txnId = await insertChatRow(deps.db, id, row, user);
        await finishPending(deps.db, id);
        const cashNote = row.method === "cash" ? "\nמזומן: נשמר לידיעה בלבד. ההוצאה נספרת דרך המשיכה מהכספומט." : "";
        await deps.tg.editMessage(chatId, msgId, `${rowText(row)}\nנשמר ✓${cashNote}`, savedButtons(txnId));
        return;
      }
      if (op === "e") { await deps.tg.editMessage(chatId, msgId, "בחר בלוק:", categoryButtons(id)); return; }
      // ➕ from a no-op fix: show the new row with the usual confirm buttons (or the block menu if the label is unknown).
      if (op === "n") {
        if (!isKnownLabel(deps.taxonomy, row.category, row.subcategory)) { await deps.tg.editMessage(chatId, msgId, `${row.description} ${money(row.amount)}, ${row.date}\nלאיזה בלוק זה שייך?`, categoryButtons(id)); return; }
        await deps.tg.editMessage(chatId, msgId, rowText(row), confirmButtons(id));
        return;
      }
      if (op === "k") {
        const category = CATEGORIES[Number(b)];
        if (!category) return;
        await updatePending(deps.db, id, { ...row, category, subcategory: "" });
        await deps.tg.editMessage(chatId, msgId, `${category}: בחר שורה`, labelButtons(id, category));
        return;
      }
      if (op === "l") {
        const subcategory = deps.taxonomy[row.category]?.[Number(b)];
        if (!subcategory) { await deps.tg.editMessage(chatId, msgId, STALE_LABEL, labelButtons(id, row.category)); return; }
        const next = { ...row, subcategory };
        await updatePending(deps.db, id, next);
        await deps.tg.editMessage(chatId, msgId, rowText(next), confirmButtons(id));
        return;
      }
    }

    if (p.kind === "fix_pick" && op === "f") {
      const f = p.payload as unknown as FixPickPayload;
      await finishPending(deps.db, id);
      const row = await chatRowById(deps.db, f.ids[Number(b)] ?? -1);
      if (!row) { await deps.tg.editMessage(chatId, msgId, "השורה הזאת כבר הוסרה."); return; }
      await deps.tg.editMessage(chatId, msgId, `נבחרה: ${row.description} ${money(Math.abs(row.amount))}, ${row.date}`);
      await onFix(chatId, user, { ...f.intent, rowId: row.id }, [row], f.text, true);
      return;
    }

    if (p.kind === "fix" && op === "u") {
      const f = p.payload as unknown as FixPayload;
      const row = await chatRowById(deps.db, f.txnId);
      await finishPending(deps.db, id);
      if (!row) { await deps.tg.editMessage(chatId, msgId, "השורה הזאת כבר הוסרה."); return; }
      await updateChatRow(deps.db, row.id, { ...(f.amount !== null && { amount: f.amount }), ...(f.date !== null && { date: f.date }) });
      const after = { ...row, ...(f.amount !== null && { amount: row.amount < 0 ? -f.amount : f.amount }), ...(f.date !== null && { date: f.date }) };
      await deps.tg.editMessage(chatId, msgId, `${txnText(after)}\nעודכן ✓`, savedButtons(row.id));
      return;
    }

    if (p.kind === "correction") {
      const c = p.payload as unknown as CorrectionPayload;
      if (op === "r" && b?.startsWith("p")) {
        const page = pickPage(id, c.candidates, Number(b.slice(1)));
        await deps.tg.editMessage(chatId, msgId, page.text, page.buttons);
        return;
      }
      if (op === "r") {
        const next = { ...c, chosen: Number(b) };
        if (!next.candidates[next.chosen]) return;
        await updatePending(deps.db, id, next);
        await askScope(chatId, id, next, msgId);
        return;
      }
      if (op === "s" && c.chosen !== null) {
        const t = c.candidates[c.chosen]!;
        const note = `chat correction by ${user}`;
        const rule =
          b === "row" ? { pattern: "", amount: null, txnHash: t.txnHash, category: c.category, subcategory: c.subcategory, note }
          : b === "amount" ? { pattern: t.merchant, amount: Math.abs(t.amount), txnHash: null, category: c.category, subcategory: c.subcategory, note }
          : { pattern: t.merchant, amount: null, txnHash: null, category: c.category, subcategory: c.subcategory, note };
        // Every correction is a rule (decision 2026-12-03); the scope decides how far it reaches.
        await addRule(deps.db, rule, user);
        await setCategory(deps.db, t.id, c.category, c.subcategory, user);
        await finishPending(deps.db, id);
        const scope = b === "row" ? "רק השורה הזאת" : b === "amount" ? "בית העסק בסכום הזה" : "כל העסקאות בבית העסק";
        await deps.tg.editMessage(chatId, msgId, `${t.merchant} → ${c.category} / ${c.subcategory} (${scope}) ✓`);
      }
    }
  }

  return {
    async handle(update: TgUpdate): Promise<void> {
      if (update.message) await onMessage(update.message);
      else if (update.callback_query) await onCallback(update.callback_query);
    },
    sendQuestions,
  };
}

export type Chat = ReturnType<typeof createChat>;
