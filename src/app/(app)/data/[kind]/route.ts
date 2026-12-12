import { getFormatter, getTranslations } from "next-intl/server";
import { z } from "zod";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser, getCurrentUser } from "@/lib/auth/session";
import { IO_KINDS, MAX_ROWS, MAX_SHEET_EXPORT_ROWS, exportData, fieldLabel, ioFields, ioOptions, isIoKind, templateHelp } from "@/lib/data-io/engine";
import { safeFileName, toCsv } from "@/lib/domain/data-io";
import { renderTablePdf } from "@/lib/pdf/table";
import { writeWorkbook } from "@/lib/spreadsheet";
import { serverToday } from "@/lib/time/server";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * Téléchargement d'une liste : ?format=xlsx | csv | pdf | modele (modèle d'import vierge avec aide).
 * Mêmes droits que l'écran : capacité de lecture + RLS (aucune ligne hors périmètre).
 */
export async function GET(req: Request, { params }: { params: Promise<{ kind: string }> }) {
  const user = await getCurrentUser();
  if (!user) return new Response("Unauthorized", { status: 401 });
  const { kind } = await params;
  if (!isIoKind(kind) || !can(user.role, IO_KINDS[kind].view)) return new Response("Not found", { status: 404 });
  const sp = new URL(req.url).searchParams;
  const format = sp.get("format") ?? "xlsx";
  const projectId = z.uuid().safeParse(sp.get("project_id")).data;
  const t = await getTranslations();
  const fmt = await getFormatter();
  const title = t(`dataIo.kind.${kind}`);
  const stamp = (await serverToday());
  const name = `${safeFileName(title)}-${stamp}`;

  if (format === "modele") {
    const fields = ioFields(kind, { projectFixed: !!projectId });
    const options = await dbAsCurrentUser((tx) => ioOptions(tx, fields, { projectId }));
    const buf = await writeWorkbook([
      { name: title, header: fields.map((f) => fieldLabel(f, t)), rows: [], widths: fields.map(() => 20) },
      { name: t("dataIo.help"), header: [t("dataIo.column"), t("dataIo.required"), t("dataIo.allowed")], rows: templateHelp(fields, options, t), widths: [28, 12, 90] },
    ]);
    return file(buf, XLSX, `modele-${safeFileName(title)}.xlsx`);
  }
  const data = await dbAsCurrentUser((tx) => exportData(tx, kind, t, { projectId, limit: format === "pdf" ? MAX_ROWS : MAX_SHEET_EXPORT_ROWS }));
  // Export partiel : signalé dans le nom du fichier, un en-tête et (XLSX) une feuille d'avertissement — jamais en silence
  const part = data.truncated ? "-partiel" : "";
  const flag = data.truncated ? { "X-KBIO-Truncated": String(data.rows.length) } : undefined;
  if (format === "csv") return file(Buffer.from(toCsv(data.header, data.rows), "utf8"), "text/csv; charset=utf-8", `${name}${part}.csv`, flag);
  if (format === "pdf") {
    const buf = await renderTablePdf({
      title, header: data.header, rows: data.rows,
      subtitle: `${t("dataIo.pdfSubtitle", { n: data.rows.length, date: fmt.dateTime(new Date(), { dateStyle: "long", timeStyle: "short" }) })}${data.truncated ? ` · ${t("dataIo.truncated")}` : ""}`,
      footer: `K'BIO ONE · ${title}`,
    });
    return file(buf, "application/pdf", `${name}.pdf`);
  }
  const buf = await writeWorkbook([
    { name: title, header: data.header, rows: data.rows, widths: data.header.map(() => 20) },
    ...(data.truncated ? [{ name: t("dataIo.warningSheet"), header: [t("dataIo.warningSheet")], rows: [[t("dataIo.truncatedSheet", { n: data.rows.length })]], widths: [100] }] : []),
  ]);
  return file(buf, XLSX, `${name}${part}.xlsx`, flag);
}

function file(buf: Buffer, type: string, filename: string, extra?: Record<string, string>) {
  return new Response(new Uint8Array(buf), { headers: { "Content-Type": type, "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store", ...extra } });
}
