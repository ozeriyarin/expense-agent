import { unzipSync, zipSync, type Zippable } from "fflate";

/** One cell change. Strings are written inline; formulas keep the cell's style and carry a cached value. */
export type CellEdit =
  | { ref: string; kind: "text"; text: string }
  | { ref: string; kind: "formula"; formula: string; cached: number }
  | { ref: string; kind: "number"; value: number };

const dec = new TextDecoder();
const enc = new TextEncoder();

function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function colNumber(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? "";
  return [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
}

function rowNumber(ref: string): number {
  return Number(/\d+$/.exec(ref)?.[0]);
}

/** Path of a sheet's XML part inside the package, resolved through workbook.xml and its rels. */
export function sheetPart(files: Record<string, Uint8Array>, sheetName: string): string {
  const workbook = dec.decode(files["xl/workbook.xml"]);
  const sheet = [...workbook.matchAll(/<sheet\b[^>]*>/g)].map((m) => m[0]).find((tag) => tag.includes(`name="${xmlEscape(sheetName)}"`));
  if (!sheet) throw new Error(`sheet ${sheetName} not found`);
  const rid = /r:id="([^"]+)"/.exec(sheet)?.[1];
  const rels = dec.decode(files["xl/_rels/workbook.xml.rels"]);
  const rel = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((tag) => tag.includes(`Id="${rid}"`));
  const target = rel ? /Target="([^"]+)"/.exec(rel)?.[1] : undefined;
  if (!target) throw new Error(`no part for sheet ${sheetName}`);
  return target.startsWith("/") ? target.slice(1) : `xl/${target}`;
}

function buildCell(ref: string, attrs: string, edit: CellEdit): string {
  const kept = attrs.replace(/\s+t="[^"]*"/, "");
  if (edit.kind === "text") return `<c r="${ref}"${kept} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(edit.text)}</t></is></c>`;
  if (edit.kind === "number") return `<c r="${ref}"${kept}><v>${edit.value}</v></c>`;
  return `<c r="${ref}"${kept}><f>${xmlEscape(edit.formula)}</f><v>${edit.cached}</v></c>`;
}

/** Applies edits to one sheet's XML. Existing cells keep their style; missing cells are inserted in column order. */
export function editSheetXml(xml: string, edits: CellEdit[]): string {
  let out = xml;
  for (const edit of edits) {
    const cellRe = new RegExp(`<c r="${edit.ref}"([^>]*?)(/>|>[\\s\\S]*?</c>)`);
    const existing = cellRe.exec(out);
    if (existing) {
      out = out.replace(cellRe, buildCell(edit.ref, existing[1] ?? "", edit));
      continue;
    }
    // An empty row may be self-closing; open it first so the insert cannot run into the next row's body.
    out = out.replace(new RegExp(`(<row r="${rowNumber(edit.ref)}"[^>]*?)\\s*/>`), "$1></row>");
    const rowRe = new RegExp(`(<row r="${rowNumber(edit.ref)}"[^>]*>)([\\s\\S]*?)(</row>)`);
    const row = rowRe.exec(out);
    if (!row) throw new Error(`row of ${edit.ref} not found`);
    const cells = [...(row[2] ?? "").matchAll(/<c r="([A-Z]+\d+)"[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g)];
    const after = cells.find((c) => colNumber(c[1]!) > colNumber(edit.ref));
    const fresh = buildCell(edit.ref, "", edit);
    const body = after ? row[2]!.replace(after[0], fresh + after[0]) : row[2] + fresh;
    out = out.replace(rowRe, `${row[1]}${body}${row[3]}`);
  }
  return out;
}

/** Ask Excel to recalculate every formula on open, so totals and the yearly summary pick up the new values. */
export function forceRecalcOnLoad(workbookXml: string): string {
  if (/<calcPr\b[^>]*fullCalcOnLoad=/.test(workbookXml)) return workbookXml.replace(/fullCalcOnLoad="[^"]*"/, 'fullCalcOnLoad="1"');
  if (/<calcPr\b/.test(workbookXml)) return workbookXml.replace(/<calcPr\b/, '<calcPr fullCalcOnLoad="1"');
  // Schema order: calcPr follows sheets / definedNames and precedes elements like extLst.
  const anchor = workbookXml.includes("</definedNames>") ? "</definedNames>" : "</sheets>";
  return workbookXml.replace(anchor, `${anchor}<calcPr fullCalcOnLoad="1"/>`);
}

/**
 * Edits cells of one sheet inside an xlsx package and leaves every other part (charts, drawings, comments, other
 * sheets, styles, shared strings) unchanged in content. Chosen over exceljs, which drops charts on save.
 */
export function editWorkbookCells(xlsx: Uint8Array, sheetName: string, edits: CellEdit[]): Uint8Array {
  const files = unzipSync(xlsx);
  const part = sheetPart(files, sheetName);
  const sheet = files[part];
  if (!sheet) throw new Error(`missing part ${part}`);
  files[part] = enc.encode(editSheetXml(dec.decode(sheet), edits));
  files["xl/workbook.xml"] = enc.encode(forceRecalcOnLoad(dec.decode(files["xl/workbook.xml"])));
  const zippable: Zippable = {};
  for (const [name, data] of Object.entries(files)) zippable[name] = [data, { level: 6 }];
  return zipSync(zippable);
}
