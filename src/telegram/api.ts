// Thin Telegram Bot API adapter over fetch (decision 2026-12-03); the token never appears in errors or logs.

export interface TgUser {
  id: number;
  first_name?: string;
}

export interface TgMessage {
  message_id: number;
  chat: { id: number };
  from?: TgUser;
  text?: string;
  /** A file sent to the bot (the month's exports). */
  document?: { file_id: string; file_name?: string; file_size?: number };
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
  /** Sends a file the owner can open on the phone (bots may send up to 50 MB). */
  sendDocument(chatId: number, file: { name: string; bytes: Uint8Array }, caption?: string): Promise<TgMessage>;
  /** The bytes of a file the owner sent (Telegram serves files up to 20 MB). */
  downloadFile(fileId: string): Promise<Uint8Array>;
  /** A message with one button that opens a Mini App at `url` (spec v14 D3). */
  sendAppButton(chatId: number, text: string, button: string, url: string): Promise<TgMessage>;
}

const markup = (buttons?: Buttons) =>
  buttons ? { reply_markup: { inline_keyboard: buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) } } : {};

export class BotApi implements TelegramApi {
  constructor(private readonly token: string, private readonly fetchFn: typeof fetch = fetch) {
    if (!token) throw new Error("telegram: missing bot token");
  }

  /** JSON body, or multipart when a file goes up (FormData sets its own content type). */
  private async call<T>(method: string, body: Record<string, unknown> | FormData, signal?: AbortSignal): Promise<T> {
    let res: Response;
    const multipart = body instanceof FormData;
    try {
      res = await this.fetchFn(`https://api.telegram.org/bot${this.token}/${method}`, {
        method: "POST",
        ...(!multipart && { headers: { "content-type": "application/json" } }),
        body: multipart ? body : JSON.stringify(body),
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

  /** The webhook URL Telegram posts to, or "" when the bot is in polling mode. */
  async webhookUrl(): Promise<string> {
    return (await this.call<{ url?: string }>("getWebhookInfo", {})).url ?? "";
  }

  /** Telegram's "/" menu (spec v9 H2); names are a-z, descriptions up to 256 characters. */
  async setCommands(commands: Array<{ command: string; description: string }>): Promise<void> {
    await this.call("setMyCommands", { commands });
  }

  sendAppButton(chatId: number, text: string, button: string, url: string): Promise<TgMessage> {
    return this.call("sendMessage", { chat_id: chatId, text, reply_markup: { inline_keyboard: [[{ text: button, web_app: { url } }]] } });
  }

  /** The menu button beside the message box of one private chat opens the Mini App (spec v14 D3). */
  async setMenuButton(chatId: number, text: string, url: string): Promise<void> {
    await this.call("setChatMenuButton", { chat_id: chatId, menu_button: { type: "web_app", text, web_app: { url } } });
  }

  /** Back to polling (the PC bot); the cloud sets it again with its deploy step. */
  async deleteWebhook(): Promise<void> {
    await this.call("deleteWebhook", { drop_pending_updates: false });
  }

  sendDocument(chatId: number, file: { name: string; bytes: Uint8Array }, caption?: string): Promise<TgMessage> {
    const form = new FormData();
    form.set("chat_id", String(chatId));
    // Telegram caps a caption at 1024 characters.
    if (caption) form.set("caption", caption.slice(0, 1024));
    form.set("document", new Blob([new Uint8Array(file.bytes)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), file.name);
    return this.call("sendDocument", form);
  }

  async downloadFile(fileId: string): Promise<Uint8Array> {
    const file = await this.call<{ file_path?: string }>("getFile", { file_id: fileId });
    if (!file.file_path) throw new Error("telegram getFile: no file path");
    let res: Response;
    try { res = await this.fetchFn(`https://api.telegram.org/file/bot${this.token}/${file.file_path}`); }
    catch (error) { throw new Error(`telegram download: ${(error instanceof Error ? error.message : String(error)).split(this.token).join("<token>")}`); }
    if (!res.ok) throw new Error(`telegram download: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }
}

/** Records everything the bot sends; tests read `sent` and `edits`. */
export class FakeTelegram implements TelegramApi {
  readonly sent: Array<{ chatId: number; text: string; buttons?: Buttons; placeholder?: string }> = [];
  readonly edits: Array<{ chatId: number; messageId: number; text: string; buttons?: Buttons }> = [];
  readonly answered: string[] = [];
  /** file_id -> bytes the fake serves. */
  readonly files = new Map<string, Uint8Array>();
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
  readonly documents: Array<{ chatId: number; name: string; bytes: Uint8Array; caption?: string }> = [];
  async sendDocument(chatId: number, file: { name: string; bytes: Uint8Array }, caption?: string): Promise<TgMessage> {
    this.documents.push({ chatId, name: file.name, bytes: file.bytes, ...(caption && { caption }) });
    return { message_id: this.nextId++, chat: { id: chatId } };
  }
  readonly appButtons: Array<{ chatId: number; text: string; button: string; url: string }> = [];
  async sendAppButton(chatId: number, text: string, button: string, url: string): Promise<TgMessage> {
    this.appButtons.push({ chatId, text, button, url });
    return { message_id: this.nextId++, chat: { id: chatId }, text };
  }
  async downloadFile(fileId: string): Promise<Uint8Array> {
    const bytes = this.files.get(fileId);
    if (!bytes) throw new Error("no such file");
    return bytes;
  }
}
