import "server-only";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { pdfSafe } from "@/lib/pdf/intervention-report";

/**
 * Documents client aux couleurs K'BIO (marine #1a2b3e, sarcelle #0b6e74) : offre commerciale et demande de prix.
 * Même contenu en PDF, Word (OOXML minimal) et Excel ; aucune donnée interne (achat, marge) n'y figure.
 */
export interface BrandedDoc {
  kind: string;            // « Offre commerciale », « Demande de prix »…
  title: string;
  reference: string;
  date: string;
  issuer: string;          // espace (tenant)
  recipient: { label: string; lines: string[] };
  intro: [string, string][];
  table: { header: string[]; rows: string[][]; widths: number[]; align?: ("l" | "r")[] };
  totals: [string, string][];
  notes: { title: string; text: string }[];
  draft: boolean;
  draftLabel: string;
  footer: string;
}

const NAVY = rgb(0x1a / 255, 0x2b / 255, 0x3e / 255);
const TEAL = rgb(0x0b / 255, 0x6e / 255, 0x74 / 255);
const LIGHT = rgb(0.93, 0.96, 0.96);
const A4: [number, number] = [595.28, 841.89];
const M = 42;

export async function brandedPdf(d: BrandedDoc): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(pdfSafe(`${d.kind} ${d.reference}`)); pdf.setProducer("K'BIO ONE"); pdf.setCreator("K'BIO ONE");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const width = A4[0] - 2 * M;
  let page!: PDFPage; let y = 0;
  const wrap = (text: string, f: PDFFont, size: number, w: number): string[] => {
    const out: string[] = [];
    for (const para of pdfSafe(text).split("\n")) {
      let cur = "";
      for (const word of para.split(" ")) {
        const tt = cur ? `${cur} ${word}` : word;
        if (f.widthOfTextAtSize(tt, size) <= w || !cur) { cur = tt; continue; }
        out.push(cur); cur = word;
      }
      out.push(cur);
    }
    return out;
  };
  const newPage = () => {
    page = pdf.addPage(A4);
    page.drawRectangle({ x: 0, y: A4[1] - 54, width: A4[0], height: 54, color: NAVY });
    page.drawRectangle({ x: 0, y: A4[1] - 58, width: A4[0], height: 4, color: TEAL });
    page.drawText("K'BIO", { x: M, y: A4[1] - 36, size: 20, font: bold, color: rgb(1, 1, 1) });
    page.drawText(pdfSafe(d.issuer), { x: M + 80, y: A4[1] - 34, size: 9, font, color: rgb(0.7, 0.76, 0.82) });
    page.drawText(pdfSafe(d.kind.toUpperCase()), { x: A4[0] - M - bold.widthOfTextAtSize(pdfSafe(d.kind.toUpperCase()), 10), y: A4[1] - 34, size: 10, font: bold, color: rgb(0.49, 0.78, 0.76) });
    if (d.draft) page.drawText(pdfSafe(d.draftLabel), { x: 120, y: 360, size: 44, font: bold, color: rgb(0.92, 0.92, 0.92), rotate: degrees(35) });
    y = A4[1] - 80;
  };
  const ensure = (h: number) => { if (y - h < M + 24) newPage(); };
  const text = (s: string, o: { size?: number; f?: PDFFont; color?: ReturnType<typeof rgb>; x?: number; w?: number } = {}) => {
    const size = o.size ?? 9.5, f = o.f ?? font;
    for (const l of wrap(s, f, size, o.w ?? width)) { ensure(size + 3); page.drawText(l, { x: o.x ?? M, y: y - size, size, font: f, color: o.color ?? rgb(0.1, 0.12, 0.16) }); y -= size + 3; }
  };
  newPage();
  text(d.title, { size: 15, f: bold, color: NAVY });
  text(`${d.reference} · ${d.date}`, { size: 9, color: rgb(0.35, 0.4, 0.45) });
  y -= 6;
  // Destinataire (encadré) et informations
  const top = y;
  page.drawRectangle({ x: M + width / 2 + 10, y: top - 70, width: width / 2 - 10, height: 70, borderColor: TEAL, borderWidth: 0.8 });
  page.drawText(pdfSafe(d.recipient.label), { x: M + width / 2 + 18, y: top - 14, size: 8, font: bold, color: TEAL });
  const boxW = width / 2 - 26;
  const rLines = d.recipient.lines.flatMap((l, i) => wrap(l, i === 0 ? bold : font, 9.5, boxW).map((x) => [x, i === 0] as const)).slice(0, 4);
  rLines.forEach(([l, first], i) => page.drawText(l, { x: M + width / 2 + 18, y: top - 28 - i * 11, size: 9.5, font: first ? bold : font }));
  for (const [k, v] of d.intro) {
    if (!v) continue;
    page.drawText(pdfSafe(k), { x: M, y: y - 9.5, size: 9, font: bold, color: rgb(0.3, 0.35, 0.4) });
    page.drawText(wrap(v, font, 9, width / 2 - 105)[0] ?? "", { x: M + 95, y: y - 9.5, size: 9, font });
    y -= 13;
  }
  y = Math.min(y, top - 80);
  // Tableau
  const total = d.table.widths.reduce((a, b) => a + b, 0);
  const ws = d.table.widths.map((w) => (w / total) * width);
  const row = (cells: string[], f: PDFFont, head = false) => {
    const wrapped = cells.map((c, i) => wrap(c, f, 8.5, ws[i]! - 6));
    const h = Math.max(...wrapped.map((l) => l.length)) * 11 + 5;
    ensure(h);
    if (head) page.drawRectangle({ x: M, y: y - h, width, height: h, color: NAVY });
    let x = M;
    wrapped.forEach((lines, i) => {
      const right = d.table.align?.[i] === "r";
      lines.forEach((l, j) => {
        const lw = f.widthOfTextAtSize(l, 8.5);
        page.drawText(l, { x: right ? x + ws[i]! - 3 - lw : x + 3, y: y - 11 - j * 11, size: 8.5, font: f, color: head ? rgb(1, 1, 1) : rgb(0.1, 0.12, 0.16) });
      });
      x += ws[i]!;
    });
    page.drawLine({ start: { x: M, y: y - h }, end: { x: M + width, y: y - h }, thickness: 0.4, color: rgb(0.8, 0.84, 0.86) });
    y -= h;
  };
  row(d.table.header, bold, true);
  for (const r of d.table.rows) row(r, font);
  y -= 6;
  for (const [i, [k, v]] of d.totals.entries()) {
    const last = i === d.totals.length - 1;
    ensure(18);
    if (last) page.drawRectangle({ x: M + width / 2, y: y - 16, width: width / 2, height: 16, color: LIGHT });
    page.drawText(pdfSafe(k), { x: M + width / 2 + 6, y: y - 12, size: 9.5, font: last ? bold : font, color: last ? NAVY : rgb(0.2, 0.22, 0.26) });
    const vv = pdfSafe(v);
    page.drawText(vv, { x: M + width - 6 - (last ? bold : font).widthOfTextAtSize(vv, 9.5), y: y - 12, size: 9.5, font: last ? bold : font, color: last ? NAVY : rgb(0.2, 0.22, 0.26) });
    y -= 17;
  }
  for (const n of d.notes) {
    if (!n.text) continue;
    y -= 6; ensure(30);
    text(n.title, { size: 10, f: bold, color: TEAL });
    text(n.text);
  }
  const pages = pdf.getPages();
  pages.forEach((p, i) => {
    p.drawLine({ start: { x: M, y: 32 }, end: { x: A4[0] - M, y: 32 }, thickness: 0.5, color: TEAL });
    p.drawText(pdfSafe(`${d.footer} · ${i + 1}/${pages.length}`), { x: M, y: 20, size: 7.5, font, color: rgb(0.45, 0.5, 0.55) });
  });
  return Buffer.from(await pdf.save());
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
  // caractères interdits en XML 1.0
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");

/** Document Word (.docx) : OOXML minimal, styles et couleurs K'BIO, tableau avec en-tête marine. */
export async function brandedDocx(d: BrandedDoc): Promise<Buffer> {
  const run = (t: string, o: { b?: boolean; color?: string; size?: number } = {}) =>
    `<w:r><w:rPr>${o.b ? "<w:b/>" : ""}${o.color ? `<w:color w:val="${o.color}"/>` : ""}${o.size ? `<w:sz w:val="${o.size}"/>` : ""}</w:rPr>${
      t.split("\n").map((l, i) => `${i ? "<w:br/>" : ""}<w:t xml:space="preserve">${esc(l)}</w:t>`).join("")}</w:r>`;
  const p = (content: string, o: { align?: "right" | "center"; shade?: string; space?: number } = {}) =>
    `<w:p><w:pPr>${o.shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${o.shade}"/>` : ""}${o.align ? `<w:jc w:val="${o.align}"/>` : ""}<w:spacing w:after="${o.space ?? 80}"/></w:pPr>${content}</w:p>`;
  const totalW = d.table.widths.reduce((a, b) => a + b, 0);
  const tw = (i: number) => Math.round((d.table.widths[i]! / totalW) * 9600);
  const cell = (t: string, i: number, head: boolean) =>
    `<w:tc><w:tcPr><w:tcW w:w="${tw(i)}" w:type="dxa"/>${head ? '<w:shd w:val="clear" w:color="auto" w:fill="1A2B3E"/>' : ""}</w:tcPr>${
      p(run(t, head ? { b: true, color: "FFFFFF", size: 18 } : { size: 18 }), { align: d.table.align?.[i] === "r" ? "right" : undefined, space: 0 })}</w:tc>`;
  const tbl = `<w:tbl><w:tblPr><w:tblW w:w="9600" w:type="dxa"/><w:tblBorders>${["top", "bottom", "insideH"].map((b) => `<w:${b} w:val="single" w:sz="4" w:color="C8D3D8"/>`).join("")}</w:tblBorders></w:tblPr>
    <w:tblGrid>${d.table.widths.map((_, i) => `<w:gridCol w:w="${tw(i)}"/>`).join("")}</w:tblGrid>
    <w:tr><w:trPr><w:tblHeader/></w:trPr>${d.table.header.map((h, i) => cell(h, i, true)).join("")}</w:tr>
    ${d.table.rows.map((r) => `<w:tr>${r.map((c, i) => cell(c, i, false)).join("")}</w:tr>`).join("")}</w:tbl>`;
  const body = [
    p(run("K'BIO", { b: true, color: "FFFFFF", size: 36 }) + run(`   ${d.issuer}`, { color: "B3C3D0", size: 18 }), { shade: "1A2B3E" }),
    p(run(d.kind.toUpperCase(), { b: true, color: "0B6E74", size: 20 })),
    d.draft ? p(run(d.draftLabel, { b: true, color: "C0392B", size: 22 })) : "",
    p(run(d.title, { b: true, color: "1A2B3E", size: 30 })),
    p(run(`${d.reference} · ${d.date}`, { color: "5A6672", size: 18 })),
    p(run(`${d.recipient.label} : `, { b: true, color: "0B6E74", size: 18 }) + run(d.recipient.lines.join("\n"), { size: 20 })),
    ...d.intro.filter(([, v]) => v).map(([k, v]) => p(run(`${k} : `, { b: true, size: 18 }) + run(v, { size: 18 }), { space: 20 })),
    p(""), tbl, p(""),
    ...d.totals.map(([k, v], i) => p(run(`${k} : `, { b: i === d.totals.length - 1, color: "1A2B3E" }) + run(v, { b: i === d.totals.length - 1, color: "1A2B3E" }),
      { align: "right", shade: i === d.totals.length - 1 ? "EDF5F5" : undefined })),
    ...d.notes.filter((n) => n.text).flatMap((n) => [p(run(n.title, { b: true, color: "0B6E74", size: 20 })), p(run(n.text, { size: 18 }))]),
    p(run(d.footer, { color: "7A8590", size: 14 })),
  ].join("");
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`);
  zip.file("docProps/core.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(`${d.kind} ${d.reference}`)}</dc:title><dc:creator>K'BIO ONE</dc:creator></cp:coreProperties>`);
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1000" w:right="1100" w:bottom="1000" w:left="1100" w:header="500" w:footer="500" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

/** Classeur Excel : en-tête marine, totaux, notes ; nombres conservés en valeurs numériques. */
export async function brandedXlsx(d: BrandedDoc, numeric: boolean[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "K'BIO ONE";
  const ws = wb.addWorksheet(d.kind.slice(0, 31));
  ws.addRow([`K'BIO — ${d.kind}`]).font = { bold: true, size: 14, color: { argb: "FF1A2B3E" } };
  ws.addRow([d.title]).font = { bold: true };
  ws.addRow([`${d.reference} · ${d.date}`]);
  ws.addRow([`${d.recipient.label} : ${d.recipient.lines.join(", ")}`]);
  for (const [k, v] of d.intro) if (v) ws.addRow([`${k} : ${v}`]);
  if (d.draft) ws.addRow([d.draftLabel]).font = { bold: true, color: { argb: "FFC0392B" } };
  ws.addRow([]);
  const head = ws.addRow(d.table.header);
  head.eachCell((c) => { c.font = { bold: true, color: { argb: "FFFFFFFF" } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1A2B3E" } }; });
  for (const r of d.table.rows) ws.addRow(r.map((c, i) => (numeric[i] && c !== "" && Number.isFinite(Number(c)) ? Number(c) : c)));
  ws.addRow([]);
  for (const [i, [k, v]] of d.totals.entries()) {
    const row = ws.addRow([...Array(Math.max(0, d.table.header.length - 2)).fill(null), k, Number.isFinite(Number(v)) ? Number(v) : v]);
    if (i === d.totals.length - 1) row.font = { bold: true, color: { argb: "FF0B6E74" } };
  }
  for (const n of d.notes) if (n.text) { ws.addRow([]); ws.addRow([n.title]).font = { bold: true, color: { argb: "FF0B6E74" } }; ws.addRow([n.text]); }
  d.table.widths.forEach((w, i) => { ws.getColumn(i + 1).width = Math.max(8, w * 2.2); });
  return Buffer.from(await wb.xlsx.writeBuffer());
}
