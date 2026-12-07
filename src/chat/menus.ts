import type { Buttons } from "../telegram/api.js";

/** Shown when a tapped label was removed from the sheet after its menu was sent. */
export const STALE_LABEL = "השורה הזאת כבר לא בגיליון. בחר שוב:";

/** Two label buttons per row; blanked (removed) labels are skipped but keep their index, so older menus stay right. */
export function labelRows(labels: readonly string[] | undefined, data: (index: number) => string): Buttons {
  const rows: Buttons = [];
  let shown = 0;
  (labels ?? []).forEach((l, i) => {
    if (!l) return;
    if (shown++ % 2 === 0) rows.push([]);
    rows.at(-1)!.push({ text: l, data: data(i) });
  });
  return rows;
}
