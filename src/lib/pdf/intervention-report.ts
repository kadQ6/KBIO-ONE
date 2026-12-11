import "server-only";
import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";

/** Jeu WinAnsi des polices standard : tout autre caractère est remplacé (le PDF ne doit jamais échouer sur un caractère). */
const WIN_ANSI_EXTRA = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";
export function pdfSafe(s: unknown): string {
  return String(s ?? "")
    .replace(/[   ]/g, " ").replace(/[≤]/g, "<=").replace(/[≥]/g, ">=").replace(/[→]/g, "->").replace(/[✓✔]/g, "OK")
    .replace(/\r\n?/g, "\n").replace(/\t/g, " ")
    .split("").map((c) => (c === "\n" || (c >= " " && c <= "~") || (c >= " " && c <= "ÿ") || WIN_ANSI_EXTRA.includes(c) ? c : "?")).join("");
}

export interface ReportData {
  title: string; reportNo: number; generatedAt: string; tenantName: string;
  status: string; statusLabel: string; draft: boolean;
  fields: [string, string][];
  sections: { title: string; text?: string; table?: { header: string[]; rows: string[][]; widths: number[] } }[];
  signatures: { label: string; png: Uint8Array }[];
  photos: { caption: string; bytes: Uint8Array; kind: "jpg" | "png" }[];
  footer: string;
  /** Sous-titre libre (documents de projet) ; à défaut : statut · PV n° · date. */
  subtitle?: string;
}

const A4: [number, number] = [595.28, 841.89];
const M = 42;

export async function renderInterventionReport(d: ReportData): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(pdfSafe(d.title)); pdf.setProducer("K'BIO ONE"); pdf.setCreator("K'BIO ONE");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const width = A4[0] - 2 * M;
  let page!: PDFPage;
  let y = 0;

  const newPage = () => {
    page = pdf.addPage(A4);
    y = A4[1] - M;
    if (d.draft) page.drawText(pdfSafe("BROUILLON — NON VALIDÉ"), { x: 110, y: 380, size: 46, font: bold, color: rgb(0.92, 0.92, 0.92), rotate: degrees(35) });
  };
  const ensure = (h: number) => { if (y - h < M + 24) newPage(); };
  const wrap = (text: string, f: PDFFont, size: number, w: number): string[] => {
    const lines: string[] = [];
    for (const para of pdfSafe(text).split("\n")) {
      let cur = "";
      for (const word of para.split(" ")) {
        const t = cur ? `${cur} ${word}` : word;
        if (f.widthOfTextAtSize(t, size) <= w) { cur = t; continue; }
        if (cur) lines.push(cur);
        // mot plus long que la ligne : découpe
        let rest = word;
        while (f.widthOfTextAtSize(rest, size) > w && rest.length > 1) {
          let n = rest.length - 1;
          while (n > 1 && f.widthOfTextAtSize(rest.slice(0, n), size) > w) n--;
          lines.push(rest.slice(0, n)); rest = rest.slice(n);
        }
        cur = rest;
      }
      lines.push(cur);
    }
    return lines;
  };
  const text = (s: string, opts: { size?: number; f?: PDFFont; color?: ReturnType<typeof rgb>; x?: number; w?: number } = {}) => {
    const size = opts.size ?? 9.5, f = opts.f ?? font;
    for (const line of wrap(s, f, size, opts.w ?? width)) {
      ensure(size + 3);
      page.drawText(line, { x: opts.x ?? M, y: y - size, size, font: f, color: opts.color ?? rgb(0.1, 0.12, 0.16) });
      y -= size + 3;
    }
  };
  const heading = (s: string) => {
    ensure(28); y -= 8;
    page.drawRectangle({ x: M, y: y - 16, width, height: 16, color: rgb(0.06, 0.16, 0.27) });
    page.drawText(pdfSafe(s), { x: M + 6, y: y - 12, size: 10, font: bold, color: rgb(1, 1, 1) });
    y -= 22;
  };
  const table = (t: { header: string[]; rows: string[][]; widths: number[] }) => {
    const total = t.widths.reduce((a, b) => a + b, 0);
    const ws = t.widths.map((w) => (w / total) * width);
    const row = (cells: string[], f: PDFFont, fill?: ReturnType<typeof rgb>) => {
      const wrapped = cells.map((c, i) => wrap(c, f, 8.5, ws[i]! - 6));
      const h = Math.max(...wrapped.map((l) => l.length)) * 11 + 4;
      ensure(h);
      if (fill) page.drawRectangle({ x: M, y: y - h, width, height: h, color: fill });
      let x = M;
      wrapped.forEach((lines, i) => {
        lines.forEach((l, j) => page.drawText(l, { x: x + 3, y: y - 11 - j * 11, size: 8.5, font: f }));
        x += ws[i]!;
      });
      page.drawLine({ start: { x: M, y: y - h }, end: { x: M + width, y: y - h }, thickness: 0.4, color: rgb(0.8, 0.82, 0.85) });
      y -= h;
    };
    row(t.header, bold, rgb(0.93, 0.95, 0.97));
    for (const r of t.rows) row(r, font);
  };

  newPage();
  page.drawText("K'BIO ONE", { x: M, y: y - 14, size: 14, font: bold, color: rgb(0.06, 0.16, 0.27) });
  page.drawText(pdfSafe(d.tenantName), { x: M + 90, y: y - 13, size: 9, font, color: rgb(0.4, 0.45, 0.5) });
  y -= 30;
  text(d.title, { size: 15, f: bold });
  text(d.subtitle ?? `${d.statusLabel} · PV n° ${d.reportNo} · ${d.generatedAt}`, { size: 9, color: rgb(0.35, 0.4, 0.45) });
  y -= 4;
  for (const [k, v] of d.fields) {
    if (!v) continue;
    const lines = wrap(v, font, 9.5, width - 140);
    ensure(lines.length * 12.5);
    page.drawText(pdfSafe(k), { x: M, y: y - 9.5, size: 9.5, font: bold, color: rgb(0.3, 0.35, 0.4) });
    lines.forEach((l, i) => page.drawText(l, { x: M + 140, y: y - 9.5 - i * 12.5, size: 9.5, font }));
    y -= lines.length * 12.5 + 1;
  }
  for (const s of d.sections) {
    heading(s.title);
    if (s.text) text(s.text);
    if (s.table) table(s.table);
  }
  if (d.signatures.length) {
    heading("Signatures");
    const imgs: [string, PDFImage][] = [];
    for (const s of d.signatures) imgs.push([s.label, await pdf.embedPng(s.png)]);
    let x = M;
    ensure(110);
    for (const [label, img] of imgs) {
      if (x + 160 > M + width) { x = M; y -= 110; ensure(110); }
      const dims = img.scaleToFit(150, 70);
      page.drawRectangle({ x, y: y - 80, width: 160, height: 80, borderColor: rgb(0.8, 0.82, 0.85), borderWidth: 0.5 });
      page.drawImage(img, { x: x + 5, y: y - 75, width: dims.width, height: dims.height });
      for (const [i, l] of wrap(label, font, 8, 160).slice(0, 2).entries()) page.drawText(l, { x, y: y - 91 - i * 10, size: 8, font });
      x += 172;
    }
    y -= 110;
  }
  if (d.photos.length) {
    heading("Photos");
    let x = M;
    for (const p of d.photos) {
      const img = p.kind === "png" ? await pdf.embedPng(p.bytes) : await pdf.embedJpg(p.bytes);
      const dims = img.scaleToFit(245, 170);
      if (x + 250 > M + width) { x = M; y -= 195; }
      ensure(195);
      page.drawImage(img, { x, y: y - dims.height, width: dims.width, height: dims.height });
      page.drawText(pdfSafe(p.caption).slice(0, 60), { x, y: y - 182, size: 8, font });
      x += 257;
    }
    y -= 195;
  }
  const pages = pdf.getPages();
  pages.forEach((p, i) => {
    p.drawText(pdfSafe(`${d.footer} · page ${i + 1}/${pages.length}`), { x: M, y: 22, size: 7.5, font, color: rgb(0.45, 0.5, 0.55) });
  });
  return Buffer.from(await pdf.save());
}
