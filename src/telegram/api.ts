/**
 * Thin adapter over the Telegram Bot API (decision 2026-12-03: plain fetch, no bot library).
 * Only the calls the chat path needs. The token never appears in errors or logs.
 */

export interface TgUser {
  id: number;
  first_name?: string;
}

export interface TgMessage {
  message_id: number;
  chat: { id: number };
  from?: TgUser;
  text?: string;
}

export interface TgCallbackQuery {
  id: string;
  from: TgUser;
  message?: TgMessage;
  data?: string;
}

export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: TgCallbackQuery;
}

/** One row of buttons per inner array. `data` comes back in the callback query (max 64 bytes). */
export type Buttons = Array<Array<{ text: string; data: string }>>;

export interface TelegramApi {
  getUpdates(offset: number, timeoutSec: number, signal?: AbortSignal): Promise<TgUpdate[]>;
  sendMessage(chatId: number, text: string, buttons?: Buttons): Promise<TgMessage>;
  /** A message that opens the owner's keyboard as a reply to it, with a grey hint in the box (Telegram ForceReply). */
  sendPrompt(chatId: number, text: string, placeholder: string): Promise<TgMessage>;
  editMessage(chatId: number, messageId: number, text: string, buttons?: Buttons): Promise<void>;
  answerCallback(callbackId: string, text?: string): Promise<void>;
}

const markup = (buttons?: Buttons) =>
  buttons ? { reply_markup: { inline_keyboard: buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) } } : {};

export class BotApi implements TelegramApi {
  constructor(private readonly token: string, private readonly fetchFn: typeof fetch = fetch) {
    if (!token) throw new Error("telegram: missing bot token");
  }

  private async call<T>(method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(`https://api.telegram.org/bot${this.token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        ...(signal && { signal }),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`telegram ${method}: ${message.split(this.token).join("<token>")}`);
    }
    const json = (await res.json()) as { ok: boolean; result?: T; description?: string };
    if (!json.ok) throw new Error(`telegram ${method}: ${res.status} ${json.description ?? ""}`.trim());
    return json.result as T;
  }

  getUpdates(offset: number, timeoutSec: number, signal?: AbortSignal): Promise<TgUpdate[]> {
    return this.call("getUpdates", { offset, timeout: timeoutSec, allowed_updates: ["message", "callback_query"] }, signal);
  }

  sendMessage(chatId: number, text: string, buttons?: Buttons): Promise<TgMessage> {
    return this.call("sendMessage", { chat_id: chatId, text, ...markup(buttons) });
  }

  sendPrompt(chatId: number, text: string, placeholder: string): Promise<TgMessage> {
    // Telegram caps the hint at 64 characters.
    return this.call("sendMessage", { chat_id: chatId, text, reply_markup: { force_reply: true, input_field_placeholder: placeholder.slice(0, 64) } });
  }

  async editMessage(chatId: number, messageId: number, text: string, buttons?: Buttons): Promise<void> {
    await this.call("editMessageText", { chat_id: chatId, message_id: messageId, text, ...markup(buttons) });
  }

  async answerCallback(callbackId: string, text?: string): Promise<void> {
    await this.call("answerCallbackQuery", { callback_query_id: callbackId, ...(text && { text }) });
  }
}

/** Records everything the bot sends; tests read `sent` and `edits`. */
export class FakeTelegram implements TelegramApi {
  readonly sent: Array<{ chatId: number; text: string; buttons?: Buttons; placeholder?: string }> = [];
  readonly edits: Array<{ chatId: number; messageId: number; text: string; buttons?: Buttons }> = [];
  readonly answered: string[] = [];
  private nextId = 1;
  constructor(private queue: TgUpdate[][] = []) {}

  async getUpdates(): Promise<TgUpdate[]> {
    return this.queue.shift() ?? [];
  }
  async sendMessage(chatId: number, text: string, buttons?: Buttons): Promise<TgMessage> {
    this.sent.push({ chatId, text, ...(buttons && { buttons }) });
    return { message_id: this.nextId++, chat: { id: chatId }, text };
  }
  async sendPrompt(chatId: number, text: string, placeholder: string): Promise<TgMessage> {
    this.sent.push({ chatId, text, placeholder });
    return { message_id: this.nextId++, chat: { id: chatId }, text };
  }
  async editMessage(chatId: number, messageId: number, text: string, buttons?: Buttons): Promise<void> {
    this.edits.push({ chatId, messageId, text, ...(buttons && { buttons }) });
  }
  async answerCallback(callbackId: string): Promise<void> {
    this.answered.push(callbackId);
  }
}
