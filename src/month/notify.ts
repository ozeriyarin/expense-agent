import { questionMessages } from "../chat/questions.js";
import type { Db } from "../db/client.js";
import type { TelegramApi } from "../telegram/api.js";
import type { MonthDeps } from "./index.js";
import { slotMessages } from "./slots.js";

/** Where a month run talks to the owner: its questions, full-block choices and the approval, in one chat. */
export function telegramNotify(db: Db, tg: TelegramApi, chatId: number): NonNullable<MonthDeps["notify"]> {
  return {
    questions: async (txnIds) => {
      const messages = await questionMessages(db, txnIds);
      for (const m of messages) await tg.sendMessage(chatId, m.text, m.buttons);
      return messages.length;
    },
    approval: async (m, text, review) => {
      // The copy goes first so ✓ stays the last thing on screen; a failed upload must not hold back the approval.
      let note = "";
      try { await tg.sendDocument(chatId, review, "העותק לבדיקה, נפתח באקסל בטלפון"); }
      catch { note = "\n(לא הצלחתי לשלוח את הקובץ עצמו, הוא שמור ליד הגיליון)"; }
      await tg.sendMessage(chatId, text + note, [[{ text: "✓ אשר והחלף", data: `M:${m}:ok` }, { text: "✗ לא עכשיו", data: `M:${m}:no` }]]);
    },
    slots: async (ids) => {
      const messages = await slotMessages(db, ids);
      for (const m of messages) await tg.sendMessage(chatId, m.text, m.buttons);
      return messages.length;
    },
  };
}
