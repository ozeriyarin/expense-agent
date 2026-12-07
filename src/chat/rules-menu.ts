import { matchKey } from "../categorize/rules.js";
import { CATEGORIES, type Taxonomy } from "../categorize/taxonomy.js";
import type { Db } from "../db/client.js";
import { activateRule, addRule, deactivateRule, getRule, loadRules, type StoredRule } from "../db/rules.js";
import type { Buttons, TelegramApi } from "../telegram/api.js";
import { clearState, getState, setState } from "./store.js";
import { labelRows, STALE_LABEL } from "./menus.js";

/**
 * "חוקים" in the chat (decision 2026-12-06): list the merchant rules, switch one off or back on, and add a new one
 * (merchant name, then block and label). Callback data starts with "R:"; rules are never deleted, only switched off.
 */

const PAGE = 8;
const WAIT_MINUTES = 10;
const FILTER = "rules_filter";
export const AWAIT_RULE = "await_rule_pattern";
const DRAFT = "rule_draft";

const ruleLine = (r: StoredRule) => `${r.pattern}${r.amount === null ? "" : ` (${r.amount} ₪)`} → ${r.category ? `${r.category} / ${r.subcategory}` : "לא נספר"}`;
const short = (s: string) => (s.length > 18 ? `${s.slice(0, 17)}…` : s);

export function rulesMenu(deps: { db: Db; tg: TelegramApi; taxonomy: Taxonomy }) {
  const { db, tg } = deps;

  async function page(chatId: number, offset: number): Promise<{ text: string; buttons: Buttons }> {
    const filter = (await getState<{ text: string }>(db, chatId, FILTER, 60))?.text ?? "";
    const all = (await loadRules(db)).filter((r) => r.txnHash === null).reverse(); // newest first; one-row rules stay out
    const hits = filter ? all.filter((r) => matchKey(`${r.pattern} ${r.subcategory}`).includes(matchKey(filter))) : all;
    const shown = hits.slice(offset, offset + PAGE);
    const head = filter ? `חוקים עם "${filter}": ${hits.length}` : `חוקים פעילים: ${hits.length} (החדשים קודם)`;
    const text = shown.length ? `${head}\n${shown.map((r, i) => `${offset + i + 1}. ${ruleLine(r)}`).join("\n")}\nלחיצה על ❌ מכבה חוק (אפשר להחזיר).` : `${head}\nלא נמצאו חוקים.`;
    const buttons: Buttons = [];
    shown.forEach((r, i) => { if (i % 2 === 0) buttons.push([]); buttons.at(-1)!.push({ text: `❌ ${short(r.pattern)}`, data: `R:x:${r.id}` }); });
    const nav = [
      ...(offset > 0 ? [{ text: "◀ הקודמים", data: `R:l:${Math.max(0, offset - PAGE)}` }] : []),
      ...(offset + PAGE < hits.length ? [{ text: "הבאים ▶", data: `R:l:${offset + PAGE}` }] : []),
    ];
    if (nav.length) buttons.push(nav);
    buttons.push([{ text: "➕ חוק חדש", data: "R:n" }]);
    return { text, buttons };
  }

  const blockButtons = (): Buttons => {
    const rows: Buttons = [];
    CATEGORIES.forEach((c, i) => { if (i % 2 === 0) rows.push([]); rows.at(-1)!.push({ text: c, data: `R:b:${i}` }); });
    return rows;
  };
  const labelButtons = (b: number): Buttons => {
    const rows = labelRows(deps.taxonomy[CATEGORIES[b]!], (i) => `R:p:${b}:${i}`);
    rows.push([{ text: "↩ חזרה", data: "R:k" }]);
    return rows;
  };

  async function askPattern(chatId: number): Promise<void> {
    await setState(db, chatId, AWAIT_RULE, {});
    await tg.sendPrompt(chatId, "חוק חדש: מה כתוב בשם בית העסק? (מספיק חלק מהשם)", "למשל עירית מודיעין");
  }

  return {
    /** "חוקים" or "חוקים <text>". */
    async list(chatId: number, filter: string): Promise<void> {
      if (filter) await setState(db, chatId, FILTER, { text: filter });
      else await clearState(db, chatId, FILTER);
      const p = await page(chatId, 0);
      await tg.sendMessage(chatId, p.text, p.buttons);
    },

    askPattern,

    /** The typed merchant name after "חוק חדש"; returns false when no rule was being added. */
    async onText(chatId: number, text: string): Promise<boolean> {
      if (!(await getState(db, chatId, AWAIT_RULE, WAIT_MINUTES))) return false;
      await clearState(db, chatId, AWAIT_RULE);
      const pattern = text.replace(/\s+/g, " ").trim();
      if (pattern.length < 3 || pattern.length > 40 || /^[\d\s.,]+$/.test(pattern)) {
        await tg.sendMessage(chatId, "שם בית העסק צריך להיות 3 עד 40 תווים ולא רק מספרים. שלח \"חוק חדש\" ונסה שוב.");
        return true;
      }
      await setState(db, chatId, DRAFT, { pattern });
      await tg.sendMessage(chatId, `"${pattern}": לאיזה בלוק?`, blockButtons());
      return true;
    },

    /** Taps whose data starts with "R:". */
    async onTap(user: string, chatId: number, msgId: number, a?: string, b?: string, c?: string): Promise<void> {
      if (a === "l") { const p = await page(chatId, Number(b) || 0); await tg.editMessage(chatId, msgId, p.text, p.buttons); return; }
      if (a === "n") { await askPattern(chatId); return; }
      if (a === "x" || a === "on") {
        const rule = await getRule(db, Number(b));
        if (!rule) { await tg.editMessage(chatId, msgId, "החוק הזה לא נמצא."); return; }
        if (a === "x") await deactivateRule(db, rule.id); else await activateRule(db, rule.id);
        await tg.editMessage(chatId, msgId, `${a === "x" ? "כובה" : "הוחזר"}: ${ruleLine(rule)} ✓`,
          [[a === "x" ? { text: "↩ החזר", data: `R:on:${rule.id}` } : { text: "❌ כבה", data: `R:x:${rule.id}` }, { text: "לרשימה", data: "R:l:0" }]]);
        return;
      }
      const draft = await getState<{ pattern: string }>(db, chatId, DRAFT, WAIT_MINUTES);
      if (!draft) { await tg.editMessage(chatId, msgId, "פג הזמן. שלח \"חוק חדש\" ונסה שוב."); return; }
      if (a === "k") { await tg.editMessage(chatId, msgId, `"${draft.pattern}": לאיזה בלוק?`, blockButtons()); return; }
      if (a === "b") { await tg.editMessage(chatId, msgId, `"${draft.pattern}" → ${CATEGORIES[Number(b)] ?? ""}: איזו שורה?`, labelButtons(Number(b))); return; }
      if (a === "p") {
        const category = CATEGORIES[Number(b)];
        const label = category ? deps.taxonomy[category]?.[Number(c)] : undefined;
        if (!category) return;
        if (!label) { await tg.editMessage(chatId, msgId, STALE_LABEL, labelButtons(Number(b))); return; }
        await clearState(db, chatId, DRAFT);
        const id = await addRule(db, { pattern: draft.pattern, amount: null, txnHash: null, category, subcategory: label, note: "added in chat" }, `telegram:${user}`);
        await tg.editMessage(chatId, msgId, `נשמר ✓ ${draft.pattern} → ${category} / ${label}\nמהריצה הבאה, כל בית עסק ששמו מכיל את זה יתויק לבד.`, [[{ text: "↩ ביטול", data: `R:x:${id}` }]]);
      }
    },
  };
}
