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
    approval: async (m, text) => { await tg.sendMessage(chatId, text, [[{ text: "✓ אשר והחלף", data: `M:${m}:ok` }, { text: "✗ לא עכשיו", data: `M:${m}:no` }]]); },
    slots: async (ids) => {
      const messages = await slotMessages(db, ids);
      for (const m of messages) await tg.sendMessage(chatId, m.text, m.buttons);
      return messages.length;
    },
  };
}
