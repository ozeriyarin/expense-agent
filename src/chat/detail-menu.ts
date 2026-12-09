import { CATEGORIES, labelForWords, type Taxonomy } from "../categorize/taxonomy.js";
import type { Db } from "../db/client.js";
import { HEBREW_MONTHS } from "../eval/truth.js";
import { monthDetail, type MonthDetail } from "../insights/detail.js";
import { monthName, shekels } from "../insights/style.js";
import type { Buttons, TelegramApi } from "../telegram/api.js";
import type { Ledger, Terms } from "./ledger.js";
import { clearState, getState, setState } from "./store.js";

/** "פירוט" (spec v9): a block or label's charges in a month, or month by month through this year. */
export interface DetailAsk { name: string; month: string | null }

const WAIT_MINUTES = 30;
const PART = 3800; // under Telegram's 4096, with room for the "📋 עוד" line

/** "פירוט מסעדות נובמבר", "פירוט רכב ותחבורה", "פירוט דלק באוקטובר 2026"; undefined if not this command. */
export function detailCommand(text: string, today: string): DetailAsk | undefined {
  const m = /^פירוט\s+(.+)$/.exec(text.trim().replace(/[?!.]+$/, ""));
  if (!m) return undefined;
  const words = m[1]!.trim().split(/\s+/);
  let year: string | null = null;
  if (/^\d{4}$/.test(words.at(-1)!)) year = words.pop()!;
  const index = words.length > 1 ? HEBREW_MONTHS.indexOf(words.at(-1)!.replace(/^ב/, "")) : -1;
  if (index < 0) return year ? undefined : { name: words.join(" "), month: null };
  words.pop();
  const mm = String(index + 1).padStart(2, "0");
  const y = year ?? (`${today.slice(0, 4)}-${mm}` <= today.slice(0, 7) ? today.slice(0, 4) : String(Number(today.slice(0, 4)) - 1));
  return { name: words.join(" "), month: `${y}-${mm}` };
}

/** Block or label by name: exact, then a unique block containing it, then the label finder; several → choices. */
export function resolveName(taxonomy: Taxonomy, name: string): Array<{ category: string; label: string | null }> {
  const n = name.trim();
  if (CATEGORIES.includes(n)) return [{ category: n, label: null }];
  const exact = Object.entries(taxonomy).flatMap(([c, ls]) => (ls.includes(n) ? [{ category: c, label: n }] : []));
  if (exact.length) return exact;
  const blocks = CATEGORIES.filter((c) => c.includes(n));
  if (blocks.length === 1) return [{ category: blocks[0]!, label: null }];
  const found = labelForWords(taxonomy, null, n);
  if (found) return [{ category: found.category, label: found.subcategory }];
  const parts = Object.entries(taxonomy).flatMap(([c, ls]) => ls.filter((l) => l && l.includes(n)).map((l) => ({ category: c, label: l as string | null })));
  return [...blocks.map((c) => ({ category: c, label: null as string | null })), ...parts].slice(0, 8);
}

const amount = (n: number) => `${n.toLocaleString("he-IL", { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ₪`;
const day = (date: string) => `${date.slice(8, 10)}.${date.slice(5, 7)}`;

/** One month's lines: per label its charges, the 📄 mark for sheet amounts, ⚠️ when the rows miss the sheet total. */
export function monthLines(d: MonthDetail, withLabel: boolean): string[] {
  const out: string[] = [];
  for (const l of d.labels) {
    if (withLabel) out.push(`▸ ${l.label}: ${shekels(l.total)}`);
    if (l.from === "sheet") out.push(`📄 מהגיליון, בלי שמות: ${l.charges.map((c) => amount(c.amount)).join(" · ")}`);
    else for (const c of l.charges) out.push(`${day(c.date!)} · ${c.merchant} · ${amount(c.amount)}`);
    if (l.sheetTotal !== null) out.push(`⚠️ הפירוט לא מסתכם: השורות ${shekels(l.charges.reduce((s, c) => s + c.amount, 0))}, בגיליון ${shekels(l.sheetTotal)}`);
  }
  return out;
}

/** Cuts lines into messages under Telegram's size, at line ends. */
export function parts(lines: string[], size = PART): string[] {
  const out: string[] = [];
  let cur = "";
  for (const line of lines) {
    if (cur && cur.length + line.length + 1 > size) { out.push(cur); cur = ""; }
    cur = cur ? `${cur}\n${line}` : line;
  }
  if (cur) out.push(cur);
  return out;
}

export interface DetailMenuDeps {
  db: Db;
  tg: TelegramApi;
  taxonomy: Taxonomy;
  today: () => string;
  ledger?: Ledger;
  terms?: Map<string, Terms>;
  refreshLedger?: () => Promise<unknown>;
  log: (event: string, data: Record<string, unknown>) => void;
}

export function detailMenu(deps: DetailMenuDeps) {
  const { db, tg } = deps;

  async function sendParts(chatId: number, texts: string[]): Promise<void> {
    const [first, ...rest] = texts;
    if (!rest.length) { await tg.sendMessage(chatId, first!); return; }
    await setState(db, chatId, "detail_more", { rest });
    await tg.sendMessage(chatId, first!, [[{ text: `📋 עוד (${rest.length})`, data: "G:more" }]]);
  }

  async function report(chatId: number, category: string, label: string | null, month: string | null): Promise<void> {
    await deps.refreshLedger?.();
    const ledger = deps.ledger ?? new Map();
    const terms = deps.terms ?? new Map();
    const what = label ? `${label} (${category})` : category;
    const months = month ? [month] : Array.from({ length: Number(deps.today().slice(5, 7)) }, (_, i) => `${deps.today().slice(0, 4)}-${String(i + 1).padStart(2, "0")}`).reverse();
    const details = (await Promise.all(months.map((m) => monthDetail(db, ledger, terms, m, category, label)))).filter((d) => d.labels.length);
    deps.log("chat.detail", { months: months.length, found: details.length });
    if (!details.length) { await tg.sendMessage(chatId, `🧾 ${what}: אין חיובים ${month ? `ב${monthName(month)}` : `ב-${deps.today().slice(0, 4)}`}.`); return; }
    const total = details.reduce((s, d) => s + d.total, 0);
    const lines = [`🧾 פירוט · ${what} · ${month ? monthName(month) : deps.today().slice(0, 4)}: ${shekels(total)}`];
    for (const d of details) {
      if (!month) lines.push("", `— ${monthName(d.month)}: ${shekels(d.total)}${d.closed ? "" : " (החודש עוד פתוח)"}`);
      else if (!d.closed) lines.push("(החודש עוד פתוח: רק מה שנרשם עד עכשיו)");
      lines.push(...monthLines(d, label === null));
    }
    await sendParts(chatId, parts(lines));
  }

  return {
    /** "פירוט <name> [month]": the report, or the choices when the name fits several or none. */
    async ask(chatId: number, ask: DetailAsk): Promise<void> {
      const hits = resolveName(deps.taxonomy, ask.name);
      if (hits.length === 1) { await report(chatId, hits[0]!.category, hits[0]!.label, ask.month); return; }
      if (!hits.length) { await tg.sendMessage(chatId, `לא מצאתי בלוק או שורה בשם "${ask.name}". למשל "פירוט מסעדות נובמבר" או "פירוט רכב ותחבורה".`); return; }
      await setState(db, chatId, "detail_pick", { hits, month: ask.month });
      const buttons: Buttons = hits.map((h, i) => [{ text: h.label ? `${h.label} (${h.category})` : h.category, data: `G:${i}` }]);
      await tg.sendMessage(chatId, `לאיזה מהם התכוונת?`, buttons);
    },

    /** Taps: a choice from the list, or "📋 עוד" for the next part. */
    async onTap(chatId: number, msgId: number, a?: string): Promise<void> {
      if (a === "more") {
        const more = await getState<{ rest: string[] }>(db, chatId, "detail_more", WAIT_MINUTES);
        await tg.editMessage(chatId, msgId, "📋");
        if (!more?.rest.length) { await tg.sendMessage(chatId, "אין עוד. שלח את הבקשה שוב."); return; }
        await clearState(db, chatId, "detail_more");
        await sendParts(chatId, more.rest);
        return;
      }
      const pick = await getState<{ hits: Array<{ category: string; label: string | null }>; month: string | null }>(db, chatId, "detail_pick", WAIT_MINUTES);
      const hit = pick?.hits[Number(a)];
      if (!pick || !hit) { await tg.editMessage(chatId, msgId, "פג הזמן. שלח את הבקשה שוב."); return; }
      await clearState(db, chatId, "detail_pick");
      await tg.editMessage(chatId, msgId, `🧾 ${hit.label ?? hit.category}`);
      await report(chatId, hit.category, hit.label, pick.month);
    },
  };
}
