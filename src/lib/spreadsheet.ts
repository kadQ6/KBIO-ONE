import "server-only";
import ExcelJS from "exceljs";
import Papa from "papaparse";

export interface Sheet { name: string; rows: unknown[][] }

function cellValue(v: ExcelJS.CellValue): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === "object") {
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    if ("result" in v) return (v as ExcelJS.CellFormulaValue).result ?? null;
    if ("richText" in v) return (v as ExcelJS.CellRichTextValue).richText.map((r) => r.text).join("");
    if ("text" in v) return (v as ExcelJS.CellHyperlinkValue).text;
    return null;
  }
  return v;
}

/** Lignes lues par feuille au plus ; au-delà, le fichier est refusé (jamais tronqué en silence). */
export const MAX_SHEET_ROWS = 20_000;
export class SpreadsheetTooLargeError extends Error {
  code = "SPREADSHEET_TOO_LARGE";
  constructor(public rows: number) { super(`Fichier trop long (${rows} lignes, maximum ${MAX_SHEET_ROWS})`); }
}

/** Lit un classeur XLSX (valeurs calculées des formules) ou un CSV (séparateur détecté). Refuse une feuille de plus de MAX_SHEET_ROWS lignes. */
export async function readSpreadsheet(kind: "xlsx" | "csv", buf: Buffer): Promise<Sheet[]> {
  if (kind === "csv") {
    const text = buf.toString("utf8").replace(/^﻿/, "");
    const res = Papa.parse<string[]>(text, { skipEmptyLines: true });
    if (res.data.length > MAX_SHEET_ROWS) throw new SpreadsheetTooLargeError(res.data.length);
    return [{ name: "CSV", rows: res.data }];
  }
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  return wb.worksheets.map((ws) => {
    const rows: unknown[][] = [];
    ws.eachRow({ includeEmpty: true }, (row, n) => {
      if (n > MAX_SHEET_ROWS) throw new SpreadsheetTooLargeError(ws.actualRowCount);
      const vals = (row.values as ExcelJS.CellValue[]).slice(1).map(cellValue);
      rows[n - 1] = vals;
    });
    return { name: ws.name, rows: Array.from(rows, (r) => r ?? []) };
  });
}

/** Génère un classeur à partir de feuilles simples (en-têtes + lignes). */
export async function writeWorkbook(sheets: { name: string; header: string[]; rows: (string | number | null)[][]; widths?: number[] }[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "K'BIO ONE";
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name.slice(0, 31));
    ws.addRow(s.header).font = { bold: true };
    for (const r of s.rows) ws.addRow(r);
    ws.views = [{ state: "frozen", ySplit: 1 }];
    s.widths?.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
