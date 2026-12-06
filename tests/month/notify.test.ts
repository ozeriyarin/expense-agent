import { describe, expect, it } from "vitest";
import { openDb } from "../../src/db/client.js";
import { telegramNotify } from "../../src/month/notify.js";
import { BotApi, FakeTelegram } from "../../src/telegram/api.js";

const review = { name: "book - אוקטובר לבדיקה.xlsx", bytes: new Uint8Array([7, 8, 9]) };

describe("approval with the review copy (idea 4, 2026-12-06)", () => {
  it("sends the copy as a file first, then the summary with ✓ as the last message", async () => {
    const tg = new FakeTelegram();
    await telegramNotify(await openDb(":memory:"), tg, 5).approval("2026-10", "summary", review);
    expect(tg.documents).toEqual([expect.objectContaining({ chatId: 5, name: review.name })]);
    expect(tg.sent.at(-1)!.text).toBe("summary");
    expect(tg.sent.at(-1)!.buttons![0]![0]!.data).toBe("M:2026-10:ok");
  });

  it("still sends the approval when the file upload fails", async () => {
    const tg = new FakeTelegram();
    tg.sendDocument = async () => { throw new Error("telegram sendDocument: 413"); };
    await telegramNotify(await openDb(":memory:"), tg, 5).approval("2026-10", "summary", review);
    expect(tg.sent.at(-1)!.text).toMatch(/^summary\n\(לא הצלחתי לשלוח את הקובץ/);
    expect(tg.sent.at(-1)!.buttons).toBeDefined();
  });

  it("BotApi.sendDocument posts multipart with the file name and a capped caption", async () => {
    let seen: { url: string; body: FormData } | null = null;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen = { url, body: init.body as FormData };
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1, chat: { id: 5 } } }));
    }) as unknown as typeof fetch;
    await new BotApi("test-token", fakeFetch).sendDocument(5, review, "x".repeat(2000));
    expect(seen!.url).toMatch(/\/sendDocument$/);
    expect(seen!.body.get("chat_id")).toBe("5");
    expect(String(seen!.body.get("caption"))).toHaveLength(1024);
    expect((seen!.body.get("document") as File).name).toBe(review.name);
  });
});
