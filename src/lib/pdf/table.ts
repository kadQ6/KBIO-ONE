import "server-only";
import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { pdfSafe } from "./intervention-report";

/** Liste en PDF (A4 paysage) : titre, date, tableau paginé avec en-tête répété ; cellules tronquées proprement. */
export async function renderTablePdf(d: { title: string; subtitle: string; header: string[]; rows: (string | number | null)[][]; footer: string }): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(pdfSafe(d.title)); pdf.setProducer("K'BIO ONE"); pdf.setCreator("K'BIO ONE");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 841.89, H = 595.28, M = 30, size = 7.5, lh = 11;
  // Colonnes : au plus 12 ; largeur proportionnelle à la longueur médiane du contenu (bornée)
  const ncol = Math.min(12, d.header.length);
  const header = d.header.slice(0, ncol);
  const rows = d.rows.map((r) => r.slice(0, ncol).map((c) => pdfSafe(c ?? "")));
  const weight = header.map((h, i) => {
    const lens = rows.slice(0, 200).map((r) => r[i]!.length).sort((a, b) => a - b);
    return Math.min(40, Math.max(6, h.length * 0.8, lens[Math.floor(lens.length / 2)] ?? 6));
  });
  const total = weight.reduce((a, b) => a + b, 0);
  const widths = weight.map((w) => ((W - 2 * M) * w) / total);
  const fit = (s: string, w: number, f: PDFFont) => {
    if (f.widthOfTextAtSize(s, size) <= w - 4) return s;
    let t = s;
    while (t.length > 1 && f.widthOfTextAtSize(`${t}...`, size) > w - 4) t = t.slice(0, -1);
    return `${t}...`;
  };
  let page = pdf.addPage([W, H]);
  let y = H - M;
  const pages: typeof page[] = [page];
  const drawHeader = () => {
    let x = M;
    page.drawRectangle({ x: M, y: y - lh + 2, width: W - 2 * M, height: lh + 1, color: rgb(0.9, 0.93, 0.95) });
    header.forEach((h, i) => { page.drawText(fit(pdfSafe(h), widths[i]!, bold), { x: x + 2, y: y - lh + 5, size, font: bold }); x += widths[i]!; });
    y -= lh + 2;
  };
  page.drawText(pdfSafe(d.title), { x: M, y: y - 14, size: 14, font: bold }); y -= 22;
  page.drawText(pdfSafe(d.subtitle), { x: M, y: y - 8, size: 8, font, color: rgb(0.35, 0.4, 0.45) }); y -= 18;
  drawHeader();
  rows.forEach((r, ri) => {
    if (y < M + lh) { page = pdf.addPage([W, H]); pages.push(page); y = H - M; drawHeader(); }
    if (ri % 2 === 1) page.drawRectangle({ x: M, y: y - lh + 2, width: W - 2 * M, height: lh, color: rgb(0.97, 0.98, 0.99) });
    let x = M;
    r.forEach((c, i) => { page.drawText(fit(c.replace(/\n/g, " "), widths[i]!, font), { x: x + 2, y: y - lh + 5, size, font }); x += widths[i]!; });
    y -= lh;
  });
  if (rows.length === 0) page.drawText("-", { x: M + 2, y: y - lh + 5, size, font });
  pages.forEach((p, i) => p.drawText(pdfSafe(`${d.footer} · ${i + 1}/${pages.length}`), { x: M, y: 14, size: 7, font, color: rgb(0.45, 0.5, 0.55) }));
  return Buffer.from(await pdf.save());
}
