import { describe, expect, it } from "vitest";
import { openDb } from "../../src/db/client.js";
import { slotKey } from "../../src/export/month-sheet.js";
import { answerSlot, saveSlotNeeds, slotChoices, slotMessages } from "../../src/month/slots.js";

// Synthetic labels only.
describe("full-block questions (decision 2026-12-06)", () => {
  it("stores a need, asks with one button per option, and the tap becomes the month's choice", async () => {
    const db = await openDb(":memory:");
    const [id] = await saveSlotNeeds(db, "2026-07", [{ category: "דיור", subcategory: "קניות לבית", total: 12.5, options: ["replace:תבנית 20", "merge:שונות"] }]);
    const [m] = await slotMessages(db, [id!]);
    expect(m!.text).toContain('בבלוק דיור אין שורה ריקה ל"קניות לבית"');
    expect(m!.buttons.flat().map((b) => [b.text, b.data])).toEqual([["במקום: תבנית 20", `S:${id}:0`], ["לצרף לשונות", `S:${id}:1`]]);

    expect(await answerSlot(db, id!, 1)).toMatch(/קניות לבית: לצרף לשונות ✓[\s\S]*אפשר להריץ שוב את 2026-07/);
    expect(await answerSlot(db, id!, 0)).toBeNull(); // already answered
    expect(await slotChoices(db, "2026-07")).toEqual({ [slotKey("דיור", "קניות לבית")]: "merge:שונות" });
    expect(await slotMessages(db, [id!])).toEqual([]);
  });
});
