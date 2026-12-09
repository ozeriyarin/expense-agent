import { CATEGORIES, isKnownLabel, type Taxonomy } from "../categorize/taxonomy.js";
import type { Db } from "../db/client.js";
import { budgetsFor, hasBudgetFor, hasBudgets, setBudget, type Budget } from "../db/budgets.js";
import { HEBREW_MONTHS } from "../eval/truth.js";
import { averageBudgets, compareMonth, compareYears, labelLine, lastClosedMonth, samePeriodLastYear } from "../insights/compare.js";
import { answerLine, detailsReport, headlineReport, money, periodLine, yearDetails, yearReport } from "../insights/text.js";
import { monthName } from "../month/reminder.js";
import { monthRange, shekels } from "../insights/style.js";
import { leftLine, planOf, planSum } from "../insights/plan.js";
import type { Buttons, TelegramApi } from "../telegram/api.js";
import { INCOME, SAVINGS, type Ledger, type Totals } from "./ledger.js";
import { clearState, getState, setState } from "./store.js";

// "תקציב" in the chat (spec v7): reports, the starting proposal, setting a budget; taps "T:", nothing saved without ✓.

const DRAFT = "budget_draft";
const AWAIT = "await_budget_amount";
const WAIT_MINUTES = 30;
const NUMBER = /^\d+(?:\.\d{1,2})?$/;

const PROPOSAL = "budget_proposal";
const AWAIT_PROPOSAL = "await_proposal_amount";

// fromMonth is fixed when the text is shown, so ✓ saves the month the text named (states from before it have none).
interface Draft { category: string; subcategory: string | null; amount: number; fromMonth?: string }
interface Proposal { months: string[]; budgets: Array<{ category: string; amount: number }>; fromMonth?: string }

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

/** "השוואה שנתית", "השוואת שנים", "השוואה 2026": the year asked, null for the latest one, undefined if not this command. */
export function yearCommand(text: string): number | null | undefined {
  const m = /^(?:השוואה שנתית|השוואת שנים|השוואה)(?:\s+(\d{4}))?$/.exec(text.trim());
  if (!m) return undefined;
  return m[1] ? Number(m[1]) : null;
}

export function budgetMenu(deps: BudgetMenuDeps) {
  const { db, tg } = deps;
  const buttons: Buttons = [[{ text: "✓ שמור", data: "T:ok" }, { text: "✏️ סכום", data: "T:ed" }, { text: "✗ בטל", data: "T:x" }]];
  const what = (d: Draft) => d.category === INCOME ? "הכנסה צפויה"
    : `${d.category === SAVINGS ? "יעד חיסכון" : "תקציב"} ${d.subcategory ? `${d.category} / ${d.subcategory}` : d.category}`;
  const itemName = (category: string) => (category === INCOME ? "הכנסה צפויה" : category === SAVINGS ? "יעד חיסכון" : category);
  // A new line starts at the last closed month; a change starts now, so approved months keep theirs (spec v7d D5).
  const startMonth = async (category: string, subcategory: string | null) =>
    (await hasBudgetFor(db, category, subcategory))
      ? deps.today().slice(0, 7)
      : lastClosedMonth(deps.ledger ?? new Map(), deps.today()) ?? deps.today().slice(0, 7);
  // The proposal comes only before any budget exists, so all its lines are new.
  const proposalStart = () => lastClosedMonth(deps.ledger ?? new Map(), deps.today()) ?? deps.today().slice(0, 7);
  // The budgets in force this month: a budget from a closed month still applies now.
  const inForce = () => budgetsFor(db, deps.today().slice(0, 7));
  /** The left-to-plan line once this draft is saved (spec v7d D2). */
  const afterSave = async (d: Draft) => {
    const others = (await inForce()).filter((b) => !(b.category === d.category && b.subcategory === d.subcategory));
    const plan = planOf(d.amount > 0 ? [...others, { category: d.category, subcategory: d.subcategory, amount: d.amount, fromMonth: "" }] : others);
    return plan.left === null ? leftLine(plan) : `אחרי השמירה: ${leftLine(plan)}`;
  };
  const draftText = async (d: Draft & { fromMonth: string }) =>
    `${what(d)}: ${money(d.amount)} לחודש, מ${monthName(d.fromMonth)} והלאה${d.amount === 0 ? " (כלומר בלי תקציב)" : ""}.\n${await afterSave(d)}\nלשמור?`;

  const short = (s: string) => (s.length > 14 ? `${s.slice(0, 13)}…` : s);
  const proposalText = (p: Proposal & { fromMonth: string }) => {
    const lines = p.budgets.map((b, i) => `${i + 1}. ${itemName(b.category)}: ${b.amount ? money(b.amount) : b.category === SAVINGS ? "בלי יעד" : "בלי תקציב"}`);
    const plan = planOf(p.budgets.map((b) => ({ category: b.category, subcategory: null, amount: b.amount, fromMonth: p.fromMonth })));
    return [`עוד אין תקציבים. הצעה לפי הממוצע של ${monthRange(p.months[0]!, p.months.at(-1)!)}, מעוגל לעשרות:`, ...lines, leftLine(plan),
      `✓ שומר את כולם מ${monthName(p.fromMonth)} והלאה. ✏️ משנה אחד (0 = בלי תקציב).`].join("\n");
  };
  const proposalButtons = (p: Proposal): Buttons => {
    const rows: Buttons = [];
    p.budgets.forEach((b, i) => { if (i % 2 === 0) rows.push([]); rows.at(-1)!.push({ text: `✏️ ${short(itemName(b.category))}`, data: `T:pe:${i}` }); });
    rows.push([{ text: "✓ שמור הכול", data: "T:pa" }, { text: "✗ בטל", data: "T:px" }]);
    return rows;
  };

  async function report(chatId: number, month: string | null): Promise<void> {
    await deps.refreshLedger?.();
    const ledger = deps.ledger ?? new Map();
    // Before the first budget, the bare "תקציב" proposes starting budgets from the average (spec v7 B6).
    if (month === null && !(await hasBudgets(db))) {
      const p = { ...averageBudgets(ledger, deps.today()), fromMonth: proposalStart() };
      if (p.budgets.length) { await setState(db, chatId, PROPOSAL, p); await tg.sendMessage(chatId, proposalText(p), proposalButtons(p)); return; }
    }
    await sendReport(chatId, ledger, month);
  }

  async function sendReport(chatId: number, ledger: Ledger, month: string | null): Promise<void> {
    const current = deps.today().slice(0, 7);
    const target = month ?? lastClosedMonth(ledger, deps.today());
    if (!target) { await tg.sendMessage(chatId, "אין עדיין חודש סגור בגיליון להשוואה."); return; }
    if (target >= current || !ledger.has(target)) {
      await tg.sendMessage(chatId, `ל${monthName(target)} אין עדיין נתונים מלאים בגיליון. השוואה לתקציב יש רק לחודש שנסגר, כי הכרטיסים והבנק מגיעים אחרי סוף החודש.`);
      return;
    }
    const details: Buttons = [[{ text: "📋 פירוט לפי בלוקים", data: `T:d:${target}` }]];
    const budgets = await budgetsFor(db, target);
    await tg.sendMessage(chatId, headlineReport(compareMonth(ledger, budgets, target), "תקציב", budgets.length ? planOf(budgets) : undefined), details);
  }

  /** "תקציבים" (spec v7d D4): every budget in force this month with its start, then the left to plan. */
  async function list(chatId: number): Promise<void> {
    const budgets = await inForce();
    if (!budgets.length) { await tg.sendMessage(chatId, "עוד אין תקציבים. שלח \"תקציב\" להצעה לפי הממוצע, או קבע אחד, למשל \"תקציב סופר 3000\"."); return; }
    const from = (b: Budget) => `(מ${monthName(b.fromMonth)})`;
    const out = [`🎯 התקציבים ב${monthName(deps.today().slice(0, 7))}`];
    const income = budgets.find((b) => b.category === INCOME && b.subcategory === null);
    out.push(income ? `💰 הכנסה צפויה: ${shekels(income.amount)} ${from(income)}` : "💰 הכנסה צפויה: לא נקבעה");
    const savings = budgets.filter((b) => b.category === SAVINGS);
    out.push(savings.length ? savings.map((b) => `🟠 יעד חיסכון${b.subcategory ? ` / ${b.subcategory}` : ""}: ${shekels(b.amount)} ${from(b)}`).join("\n") : "🟠 יעד חיסכון: לא נקבע");
    out.push("הוצאות:");
    // Sheet order, then any block no longer in the sheet, so every amount in the sum below is listed.
    const others = [...new Set(budgets.map((b) => b.category))].filter((c) => !CATEGORIES.includes(c)).sort();
    for (const category of [...CATEGORIES.filter((c) => c !== INCOME && c !== SAVINGS), ...others]) {
      const block = budgets.find((b) => b.category === category && b.subcategory === null);
      const labels = budgets.filter((b) => b.category === category && b.subcategory !== null);
      if (block) out.push(`• ${category}: ${shekels(block.amount)} ${from(block)}`);
      for (const l of labels) out.push(block ? `   ↳ ${l.subcategory}: ${shekels(l.amount)} ${from(l)}` : `• ${category} / ${l.subcategory}: ${shekels(l.amount)} ${from(l)}`);
    }
    const plan = planOf(budgets);
    out.push("", planSum(plan), leftLine(plan));
    await tg.sendMessage(chatId, out.join("\n"));
  }

  /** 📋 under a headline: the same month's details, read again so a changed budget or sheet shows. */
  async function sendDetails(chatId: number, month: string): Promise<void> {
    await deps.refreshLedger?.();
    const ledger = deps.ledger;
    if (!ledger?.has(month)) { await tg.sendMessage(chatId, "אין נתונים לחודש הזה בגיליון."); return; }
    await tg.sendMessage(chatId, detailsReport(compareMonth(ledger, await budgetsFor(db, month), month)));
  }

  /** Taps on the starting-budget proposal: "pa" saves all, "pe:<i>" edits one, "px" cancels. */
  async function onProposalTap(user: string, chatId: number, msgId: number, a: string, b?: string): Promise<void> {
    const p = await getState<Proposal>(db, chatId, PROPOSAL, WAIT_MINUTES);
    if (!p) { await tg.editMessage(chatId, msgId, "פג הזמן. שלח \"תקציב\" שוב."); return; }
    if (a === "px") { await clearState(db, chatId, PROPOSAL); await tg.editMessage(chatId, msgId, "בוטל. אפשר לקבוע אחד אחד, למשל \"תקציב סופר 3000\"."); return; }
    if (a === "pe") {
      const item = p.budgets[Number(b)];
      if (!item) return;
      await setState(db, chatId, AWAIT_PROPOSAL, { index: Number(b) });
      await tg.sendMessage(chatId, `${itemName(item.category)}: כתוב את הסכום החודשי, למשל 3000 (0 = בלי תקציב)`);
      return;
    }
    const fromMonth = p.fromMonth ?? proposalStart();
    const kept = p.budgets.filter((x) => x.amount > 0);
    for (const x of kept) await setBudget(db, { category: x.category, subcategory: null, amount: x.amount, fromMonth, createdBy: `telegram:${user}` });
    await clearState(db, chatId, PROPOSAL);
    deps.log("budget.proposal_saved", { count: kept.length, user });
    await tg.editMessage(chatId, msgId, `נשמרו ${kept.length} תקציבים ✓ מ${monthName(fromMonth)} והלאה.`);
    await sendReport(chatId, deps.ledger ?? new Map(), null);
  }

  const current = () => deps.today().slice(0, 7);

  return {
    report,
    list,

    /** "השוואה שנתית": `year`, or the year of the last closed month, vs the year before. */
    async yearCompare(chatId: number, year: number | null): Promise<void> {
      await deps.refreshLedger?.();
      const ledger = deps.ledger ?? new Map();
      const y = year ?? Number((lastClosedMonth(ledger, deps.today()) ?? deps.today()).slice(0, 4));
      const r = compareYears(ledger, y, deps.today());
      if (!r) { await tg.sendMessage(chatId, `אין חודשים סגורים גם ב-${y} וגם ב-${y - 1} להשוואה.`); return; }
      await tg.sendMessage(chatId, yearReport(r), [[{ text: "📋 פירוט לפי בלוקים", data: `T:y:${y}` }]]);
    },

    /** "\n" + the line under an answer (spec v7 B5b, A, B): one closed month or the same period last year; else "". */
    async lineFor(from: string, to: string, category: string | null, subcategory: string | null, pick: (t: Totals) => number): Promise<string> {
      const month = from.slice(0, 7);
      const ledger = deps.ledger ?? new Map();
      if (to.slice(0, 7) !== month) {
        const r = samePeriodLastYear(ledger, from, to, deps.today(), pick);
        return r ? `\n${periodLine(r)}` : "";
      }
      if (!category || month >= current() || !ledger.has(month)) return "";
      const i = compareMonth(ledger, await budgetsFor(db, month), month);
      const l = subcategory
        ? i.labels.find((x) => x.category === category && x.subcategory === subcategory) ?? labelLine(ledger, await budgetsFor(db, month), month, category, subcategory)
        : i.blocks.find((x) => x.category === category);
      const text = l ? answerLine(l) : null;
      return text ? `\n${text}` : "";
    },

    /** A budget from a message ("תקציב סופר 3000"): checked, then shown with ✓ / ✏️ / ✗. */
    async askSet(chatId: number, it: { category: string | null; subcategory: string | null; amount: number | null }): Promise<void> {
      // Income has one expected amount for the whole block, no label budgets (spec v7d D1).
      if (it.category === INCOME && it.subcategory?.trim()) { await tg.sendMessage(chatId, "להכנסות קובעים רק סכום צפוי כולל, למשל \"הכנסה צפויה 26000\"."); return; }
      if (!it.category || !CATEGORIES.includes(it.category)) { await tg.sendMessage(chatId, "לאיזה בלוק? למשל \"תקציב סופר 3000\"."); return; }
      if (it.amount === null || !Number.isFinite(it.amount) || it.amount < 0) { await tg.sendMessage(chatId, "לא הבנתי את הסכום. למשל \"תקציב סופר 3000\"."); return; }
      const sub = it.subcategory?.trim() || null;
      if (sub && !isKnownLabel(deps.taxonomy, it.category, sub)) { await tg.sendMessage(chatId, `לא מצאתי את השורה "${sub}" ב${it.category}.`); return; }
      const draft = { category: it.category, subcategory: sub, amount: it.amount, fromMonth: await startMonth(it.category, sub) };
      await setState(db, chatId, DRAFT, draft);
      await tg.sendMessage(chatId, await draftText(draft), buttons);
    },

    /** A bare number after ✏️ is the new amount; returns false when no amount was awaited or the text is not a number. */
    async onText(chatId: number, text: string): Promise<boolean> {
      const editing = await getState<{ index: number }>(db, chatId, AWAIT_PROPOSAL, WAIT_MINUTES);
      if (editing) {
        await clearState(db, chatId, AWAIT_PROPOSAL);
        const p = await getState<Proposal>(db, chatId, PROPOSAL, WAIT_MINUTES);
        if (!p || !p.budgets[editing.index] || !NUMBER.test(text)) return false;
        p.budgets[editing.index]!.amount = Number(text);
        const next = { ...p, fromMonth: p.fromMonth ?? proposalStart() };
        await setState(db, chatId, PROPOSAL, next);
        await tg.sendMessage(chatId, proposalText(next), proposalButtons(next));
        return true;
      }
      if (!(await getState(db, chatId, AWAIT, WAIT_MINUTES))) return false;
      await clearState(db, chatId, AWAIT);
      const draft = await getState<Draft>(db, chatId, DRAFT, WAIT_MINUTES);
      if (!draft || !NUMBER.test(text)) return false;
      const next = { ...draft, amount: Number(text), fromMonth: draft.fromMonth ?? (await startMonth(draft.category, draft.subcategory)) };
      await setState(db, chatId, DRAFT, next);
      await tg.sendMessage(chatId, await draftText(next), buttons);
      return true;
    },

    /** Taps whose data starts with "T:". */
    async onTap(user: string, chatId: number, msgId: number, a?: string, b?: string): Promise<void> {
      if (a === "pa" || a === "pe" || a === "px") { await onProposalTap(user, chatId, msgId, a, b); return; }
      if (a === "d" && b && /^\d{4}-\d{2}$/.test(b)) { await sendDetails(chatId, b); return; }
      if (a === "y" && b && /^\d{4}$/.test(b)) {
        await deps.refreshLedger?.();
        const r = compareYears(deps.ledger ?? new Map(), Number(b), deps.today());
        await tg.sendMessage(chatId, r ? yearDetails(r) : "אין נתונים להשוואה.");
        return;
      }
      const draft = await getState<Draft>(db, chatId, DRAFT, WAIT_MINUTES);
      if (!draft) { await tg.editMessage(chatId, msgId, "פג הזמן. שלח את התקציב שוב, למשל \"תקציב סופר 3000\"."); return; }
      if (a === "x") { await clearState(db, chatId, DRAFT); await tg.editMessage(chatId, msgId, "בוטל."); return; }
      if (a === "ed") { await setState(db, chatId, AWAIT, {}); await tg.sendMessage(chatId, "כתוב את הסכום החודשי, למשל 3000"); return; }
      if (a !== "ok") return;
      const fromMonth = draft.fromMonth ?? (await startMonth(draft.category, draft.subcategory));
      await setBudget(db, { category: draft.category, subcategory: draft.subcategory, amount: draft.amount, fromMonth, createdBy: `telegram:${user}` });
      await clearState(db, chatId, DRAFT);
      deps.log("budget.set", { category: draft.category, label: draft.subcategory !== null, user });
      await tg.editMessage(chatId, msgId, `נשמר ✓ ${what(draft)}: ${money(draft.amount)} לחודש.\n${leftLine(planOf(await inForce()))}`);
    },
  };
}
