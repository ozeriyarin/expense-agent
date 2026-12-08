import { describe, expect, it } from "vitest";
import { arrow, mark, percentChange, periodName, shekels, signedPercent, signedShekels } from "../../src/insights/style.js";

describe("number style (spec v7c R4)", () => {
  it("whole shekels, signed, never −0", () => {
    expect(shekels(8979.78)).toBe("8,980 ₪");
    expect(shekels(-0.3)).toBe("0 ₪");
    expect(signedShekels(899.6)).toBe("+900 ₪");
    expect(signedShekels(-1600.2)).toBe("−1,600 ₪");
    expect(signedShekels(0.4)).toBe("0 ₪");
  });

  it("arrows show direction, colors show good or bad by kind; savings are always orange", () => {
    expect(arrow(900.4)).toBe("🔺 900 ₪");
    expect(arrow(-1600)).toBe("🔻 1,600 ₪");
    expect(arrow(0.2)).toBe("ללא שינוי");
    expect([mark("expense", 50), mark("expense", -50), mark("income", 50), mark("income", -50), mark("expense", 0)]).toEqual(["🔴", "🟢", "🟢", "🔴", ""]);
    expect([mark("savings", 50), mark("savings", -50), mark("savings", 0)]).toEqual(["🟠", "🟠", "🟠"]);
  });

  it("percent change, none without a base", () => {
    expect(percentChange(1090, 1000)).toBe(9);
    expect(percentChange(880, 1000)).toBe(-12);
    expect(percentChange(50, 0)).toBeNull();
    expect([signedPercent(12), signedPercent(-9), signedPercent(0)]).toEqual(["+12%", "−9%", "0%"]);
  });

  it("periods in words", () => {
    expect(periodName("2026-11-01", "2026-11-30")).toBe("נובמבר 2026");
    expect(periodName("2026-02-01", "2026-02-28")).toBe("פברואר 2026");
    expect(periodName("2026-09-01", "2026-11-30")).toBe("ספטמבר–נובמבר 2026");
    expect(periodName("2025-11-01", "2026-01-31")).toBe("נובמבר 2025–ינואר 2026");
    expect(periodName("2026-01-01", "2026-12-31")).toBe("2026");
    expect(periodName("2026-12-01", "2026-12-08")).toBe("1–8 בדצמבר 2026");
    expect(periodName("2026-12-08", "2026-12-08")).toBe("8 בדצמבר 2026");
    expect(periodName("2026-11-15", "2026-12-08")).toBe("15.11.2026–8.12.2026");
  });
});
