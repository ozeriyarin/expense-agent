import { isKnownLabel, type Taxonomy } from "../categorize/taxonomy.js";
import { CATEGORIES } from "../categorize/taxonomy.js";
import type { Core } from "../core/index.js";
import { speculate } from "../core/speculative.js";
import { GuardRejectedError } from "../core/types.js";
import type { Db } from "../db/client.js";
import { answerQuestion, listOpenQuestions } from "../db/questions.js";
import { addRule } from "../db/rules.js";
import type { Buttons, TelegramApi, TgCallbackQuery, TgMessage, TgUpdate } from "../telegram/api.js";
import { chatRequest, guardRequest, rulesGuard, type Intent } from "./prompt.js";
import {
  createPending, findCandidates, finishPending, getPending, insertChatRow, setCategory, spending, updatePending,
  type Candidate, type ChatRow,
} from "./store.js";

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
  log?: (event: string, data: Record<string, unknown>) => void;
}

export const HELP = [
  "אפשר לכתוב לי:",
  "• הוצאה או הכנסה במזומן, ביט או פייבוקס: \"קפה 18\", \"דלק 320 אתמול\", \"קיבלתי 200 בביט\"",
  "• תיקון: \"ה-75 מאתמול זה מאפיה\"",
  "• שאלה: \"כמה הוצאנו על מסעדות בנובמבר?\"",
  "• \"שאלות\" כדי לראות את השאלות הפתוחות שלי",
].join("\n");

const money = (n: number) => `${n.toLocaleString("he-IL", { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ₪`;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Israel's calendar date, whatever the server's time zone. */
export function israelToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function createChat(deps: ChatDeps) {
  const log = deps.log ?? (() => {});

  const rowText = (r: ChatRow) =>
    `${r.description} ${money(r.amount)}${r.direction === "in" ? " (הכנסה)" : ""} → ${r.category} / ${r.subcategory}, ${r.date}`;
  const confirmButtons = (id: number): Buttons => [[{ text: "✓ שמור", data: `c:${id}` }, { text: "שנה", data: `e:${id}` }, { text: "✗ בטל", data: `x:${id}` }]];
  const categoryButtons = (id: number): Buttons => {
    const rows: Buttons = [];
    CATEGORIES.forEach((c, i) => { if (i % 2 === 0) rows.push([]); rows.at(-1)!.push({ text: c, data: `k:${id}:${i}` }); });
    return rows;
  };
  const labelButtons = (id: number, category: string): Buttons => {
    const rows: Buttons = [];
    (deps.taxonomy[category] ?? []).forEach((l, i) => { if (i % 2 === 0) rows.push([]); rows.at(-1)!.push({ text: l, data: `l:${id}:${i}` }); });
    return rows;
  };

  async function sendQuestions(chatId: number): Promise<void> {
    const open = await listOpenQuestions(deps.db);
    if (open.length === 0) { await deps.tg.sendMessage(chatId, "אין שאלות פתוחות."); return; }
    for (const q of open) {
      const t = await deps.db.execute({ sql: "SELECT date, merchant, amount FROM transactions WHERE id = ?", args: [q.txnId] });
      const row = t.rows[0];
      const head = row ? `${row["date"]} · ${row["merchant"]} · ${money(Number(row["amount"]))}` : `שורה ${q.txnId}`;
      await deps.tg.sendMessage(chatId, `${head}\n${q.text}`, q.options.map((o, i) => [{ text: o === "other" ? "אחר" : o, data: `q:${q.id}:${i}` }]));
    }
  }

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
    if (candidates.length === 0) { await deps.tg.sendMessage(chatId, "לא מצאתי שורה כזאת ב-60 הימים האחרונים."); return; }
    const payload: CorrectionPayload = { category: it.category, subcategory: (it.subcategory ?? "").trim(), candidates, chosen: candidates.length === 1 ? 0 : null };
    const id = await createPending(deps.db, chatId, user, "correction", payload);
    if (payload.chosen === null) {
      await deps.tg.sendMessage(chatId, "לאיזו שורה התכוונת?", candidates.map((c, i) => [{ text: `${c.date} · ${c.merchant} · ${money(c.amount)}`, data: `r:${id}:${i}` }]));
      return;
    }
    await askScope(chatId, id, payload);
  }

  async function askScope(chatId: number, id: number, p: CorrectionPayload, messageId?: number): Promise<void> {
    const c = p.candidates[p.chosen!]!;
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

  async function onQuery(chatId: number, it: Intent): Promise<void> {
    if (!it.from || !it.to || !ISO.test(it.from) || !ISO.test(it.to)) { await deps.tg.sendMessage(chatId, "על איזו תקופה? למשל \"בנובמבר\"."); return; }
    const sub = it.subcategory?.trim() || null;
    const s = await spending(deps.db, { from: it.from, to: it.to, category: it.category, subcategory: sub, merchantWords: it.merchantWords });
    const what = [it.category, sub, it.merchantWords].filter(Boolean).join(" / ") || "הכל";
    if (s.rows === 0) { await deps.tg.sendMessage(chatId, `${it.from} עד ${it.to} · ${what}: אין עדיין שורות מסווגות לתקופה הזאת.`); return; }
    const lines = s.top.map((t) => `• ${t.label}: ${money(t.total)}`).join("\n");
    await deps.tg.sendMessage(chatId, `${it.from} עד ${it.to} · ${what}: ${money(s.total)} (${s.rows} שורות)\n${lines}`);
  }

  async function onMessage(m: TgMessage): Promise<void> {
    const user = m.from ? deps.allowed.get(m.from.id) : undefined;
    if (!user) { log("chat.ignored", { from: m.from?.id ?? null }); return; }
    const text = (m.text ?? "").trim();
    const chatId = m.chat.id;
    if (text === "/start" || text === "/help" || text === "עזרה") { await deps.tg.sendMessage(chatId, HELP); return; }
    if (text === "שאלות" || text === "/questions") { await sendQuestions(chatId); return; }
    const blocked = rulesGuard(text);
    if (blocked) { log("chat.rules_guard", { reason: blocked }); await deps.tg.sendMessage(chatId, "אני לא יכול לקבל את ההודעה הזאת (אל תשלחו מספרי כרטיס או חשבון)."); return; }

    let intent: Intent;
    try {
      const started = Date.now();
      intent = await speculate({
        guard: async (signal) => {
          const g = await deps.core.call("guard", guardRequest(text), signal);
          return g.output.ok ? { ok: true } : { ok: false, reason: g.output.reason };
        },
        main: async (signal) => (await deps.core.call("chat", chatRequest(deps.cached, text, deps.today()), signal)).output,
      });
      log("chat.parsed", { intent: intent.intent, ms: Date.now() - started });
    } catch (error) {
      if (error instanceof GuardRejectedError) { log("chat.llm_guard", { reason: error.reason }); await deps.tg.sendMessage(chatId, "זה לא משהו שאני יכול לעזור בו. כתוב \"עזרה\"."); return; }
      log("chat.error", { message: error instanceof Error ? error.message : String(error) });
      await deps.tg.sendMessage(chatId, "משהו השתבש, נסה שוב בעוד רגע.");
      return;
    }
    if (intent.intent === "add_row") return onAddRow(chatId, user, intent);
    if (intent.intent === "correction") return onCorrection(chatId, user, intent);
    if (intent.intent === "spending_query") return onQuery(chatId, intent);
    await deps.tg.sendMessage(chatId, HELP);
  }

  async function onCallback(q: TgCallbackQuery): Promise<void> {
    const user = deps.allowed.get(q.from.id);
    if (!user || !q.message || !q.data) { log("chat.ignored", { from: q.from.id }); return; }
    const chatId = q.message.chat.id;
    const msgId = q.message.message_id;
    const [op, a, b] = q.data.split(":");
    await deps.tg.answerCallback(q.id);

    if (op === "q") {
      const open = await listOpenQuestions(deps.db);
      const question = open.find((x) => x.id === Number(a));
      const answer = question?.options[Number(b)];
      if (!question || answer === undefined) { await deps.tg.editMessage(chatId, msgId, "השאלה הזאת כבר נענתה."); return; }
      await answerQuestion(deps.db, question.id, answer, `telegram:${user}`);
      await deps.tg.editMessage(chatId, msgId, `נענתה: ${answer === "other" ? "אחר" : answer} ✓`);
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
        await insertChatRow(deps.db, id, row, user);
        await finishPending(deps.db, id);
        await deps.tg.editMessage(chatId, msgId, `${rowText(row)}\nנשמר ✓`);
        return;
      }
      if (op === "e") { await deps.tg.editMessage(chatId, msgId, "בחר בלוק:", categoryButtons(id)); return; }
      if (op === "k") {
        const category = CATEGORIES[Number(b)];
        if (!category) return;
        await updatePending(deps.db, id, { ...row, category, subcategory: "" });
        await deps.tg.editMessage(chatId, msgId, `${category}: בחר שורה`, labelButtons(id, category));
        return;
      }
      if (op === "l") {
        const subcategory = deps.taxonomy[row.category]?.[Number(b)];
        if (!subcategory) return;
        const next = { ...row, subcategory };
        await updatePending(deps.db, id, next);
        await deps.tg.editMessage(chatId, msgId, rowText(next), confirmButtons(id));
        return;
      }
    }

    if (p.kind === "correction") {
      const c = p.payload as unknown as CorrectionPayload;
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
