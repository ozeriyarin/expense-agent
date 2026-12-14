import { extractTextItems } from "unpdf";
import { parseIsracardPdf, type PdfItem } from "./isracard-pdf.js";
import type { ParseResult } from "./types.js";

export const isPdf = (buf: Uint8Array): boolean => buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46;

/** Every text run of every page; pdf.js takes over the buffer it gets, so it gets a copy. */
export async function pdfItems(bytes: Uint8Array): Promise<PdfItem[]> {
  const { items } = await extractTextItems(new Uint8Array(bytes));
  return items.flatMap((page, p) => page.map((i) => ({ str: i.str, x: i.x, y: i.y, width: i.width, page: p + 1 })));
}

/** Statement PDFs: only Isracard's layout is known (spec v13 L6). */
export async function parsePdfExport(bytes: Uint8Array): Promise<ParseResult> {
  return parseIsracardPdf(await pdfItems(bytes));
}
