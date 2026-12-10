"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Download, FileSpreadsheet, Paperclip, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SidePanel } from "@/components/ui/side-panel";
import { confirmDataImportAction, previewDataImportAction, uploadDataFileAction, type ImportPreview } from "@/lib/actions/data-io";
import { uploadInboxAction } from "@/lib/actions/inbox";
import { cn } from "@/lib/utils";

const btn = "inline-flex h-9 items-center gap-1.5 rounded-md border border-border bg-surface px-3 text-sm font-medium text-fg hover:bg-surface-2";

/**
 * Barre « Fichiers » d'une liste : Exporter (Excel, CSV, PDF), Importer (Excel / CSV, aperçu et validation ligne à ligne),
 * Déposer un document (PDF, Word, Excel, CSV, photo → K'Inbox pour rattachement). Chaque bouton n'apparaît que si l'utilisateur en a le droit.
 */
export function DataMenu({ kind, projectId, canExport = true, canImport, canDeposit, extra }: {
  kind?: string; projectId?: string; canExport?: boolean; canImport: boolean; canDeposit: boolean; extra?: { href: string; label: string }[];
}) {
  const t = useTranslations("dataIo");
  const q = (format: string) => `/data/${kind}?format=${format}${projectId ? `&project_id=${projectId}` : ""}`;
  const [panel, setPanel] = useState<null | "import" | "deposit">(null);
  const menu = useRef<HTMLDetailsElement>(null);
  const close = () => { if (menu.current) menu.current.open = false; };
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("files")}>
      {kind && canExport && <details className="relative" ref={menu}>
        <summary className={cn(btn, "cursor-pointer list-none [&::-webkit-details-marker]:hidden")}><Download className="h-4 w-4" aria-hidden />{t("export")}</summary>
        <ul className="absolute right-0 z-30 mt-1 min-w-52 rounded-md border border-border bg-surface p-1 text-sm shadow-lg">
          <li><a className="block rounded px-3 py-2 hover:bg-surface-2" href={q("xlsx")} download onClick={close}>{t("asExcel")}</a></li>
          <li><a className="block rounded px-3 py-2 hover:bg-surface-2" href={q("csv")} download onClick={close}>{t("asCsv")}</a></li>
          <li><a className="block rounded px-3 py-2 hover:bg-surface-2" href={q("pdf")} download onClick={close}>{t("asPdf")}</a></li>
          {extra?.map((e) => <li key={e.href}><a className="block rounded px-3 py-2 hover:bg-surface-2" href={e.href} download onClick={close}>{e.label}</a></li>)}
        </ul>
      </details>}
      {kind && canImport && <button type="button" className={btn} onClick={() => setPanel("import")}><Upload className="h-4 w-4" aria-hidden />{t("import")}</button>}
      {canDeposit && <button type="button" className={btn} onClick={() => setPanel("deposit")}><Paperclip className="h-4 w-4" aria-hidden />{t("deposit")}</button>}
      {kind && canImport && <SidePanel open={panel === "import"} onClose={() => setPanel(null)} title={t("importTitle", { kind: t(`kind.${kind}`) })}>
        {panel === "import" && <ImportFlow kind={kind} projectId={projectId} template={q("modele")} onDone={() => setPanel(null)} />}
      </SidePanel>}
      {canDeposit && <SidePanel open={panel === "deposit"} onClose={() => setPanel(null)} title={t("deposit")}>
        {panel === "deposit" && <DepositFlow />}
      </SidePanel>}
    </div>
  );
}

function ImportFlow({ kind, projectId, template, onDone }: { kind: string; projectId?: string; template: string; onDone: () => void }) {
  const t = useTranslations();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [p, setP] = useState<ImportPreview>();
  const [result, setResult] = useState<{ created: number; failed: { line: number; message: string }[] }>();
  const ctx = projectId ? { projectId } : {};
  const fileRef = useRef<HTMLInputElement>(null);

  const upload = (fd: FormData) => start(async () => {
    setError(undefined);
    const r = await uploadDataFileAction(kind, ctx, fd);
    if (r.ok) setP(r.preview); else setError(r.error);
  });
  const refresh = (opts: { sheet?: string; headerRow?: number; mapping?: Record<string, number> }) => p && start(async () => {
    const r = await previewDataImportAction(kind, p.documentId, { sheet: p.sheet, headerRow: p.headerRow, mapping: p.mapping, ...opts }, ctx);
    if (r.ok) setP(r.preview); else setError(r.error);
  });
  const confirm = (force = false) => p && start(async () => {
    setError(undefined);
    const r = await confirmDataImportAction(kind, p.documentId, { sheet: p.sheet, headerRow: p.headerRow, mapping: p.mapping, force }, ctx);
    if (r.ok) { setResult({ created: r.created, failed: r.failed }); router.refresh(); } else setError(r.error);
  });

  if (result) return (
    <div className="space-y-3 text-sm">
      <p role="status" className="rounded-md bg-ok/10 p-3 font-medium text-ok">{t("dataIo.created", { n: result.created })}</p>
      {result.failed.length > 0 && <>
        <p className="font-medium text-warn">{t("dataIo.skipped", { n: result.failed.length })}</p>
        <ul className="max-h-64 space-y-1 overflow-auto text-xs">{result.failed.map((f) => <li key={f.line}>{t("dataIo.line", { n: f.line })} — {f.message}</li>)}</ul>
      </>}
      <Button onClick={onDone}>{t("common.close")}</Button>
    </div>
  );

  return (
    <div className="space-y-4 text-sm">
      {!p && <>
        <p className="text-muted">{t("dataIo.importHelp")}</p>
        <a href={template} download className="inline-flex items-center gap-1.5 text-accent underline"><FileSpreadsheet className="h-4 w-4" aria-hidden />{t("dataIo.template")}</a>
        <form action={upload} className="space-y-3">
          <label className="block"><span className="mb-1 block font-medium">{t("dataIo.file")}</span>
            <input ref={fileRef} name="file" type="file" required accept=".xlsx,.csv" className="block w-full text-sm" /></label>
          <Button type="submit" disabled={pending}>{pending ? t("common.loading") : t("dataIo.analyse")}</Button>
        </form>
      </>}
      {p && <>
        <p className="text-muted">{p.filename}</p>
        <div className="flex flex-wrap gap-3">
          {p.sheets.length > 1 && <label>{t("dataIo.sheet")} <select className="ml-1 rounded border border-border bg-surface px-2 py-1" value={p.sheet}
            onChange={(e) => refresh({ sheet: e.target.value, headerRow: undefined, mapping: undefined })}>{p.sheets.map((s) => <option key={s}>{s}</option>)}</select></label>}
          <label>{t("dataIo.headerRow")} <input type="number" min={1} className="ml-1 w-16 rounded border border-border bg-surface px-2 py-1" defaultValue={p.headerRow + 1}
            onBlur={(e) => { const n = Number(e.target.value) - 1; if (n >= 0 && n !== p.headerRow) refresh({ headerRow: n, mapping: undefined }); }} /></label>
        </div>
        <fieldset className="rounded-md border border-border p-3">
          <legend className="px-1 font-medium">{t("dataIo.mapping")}</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {p.fields.map((f) => (
              <label key={f.name} className="flex items-center justify-between gap-2">
                <span className="truncate">{f.label}{f.required ? " *" : ""}</span>
                <select className="w-40 rounded border border-border bg-surface px-2 py-1" value={p.mapping[f.name] ?? ""}
                  onChange={(e) => { const m = { ...p.mapping }; if (e.target.value === "") delete m[f.name]; else m[f.name] = Number(e.target.value); refresh({ mapping: m }); }}>
                  <option value="">{t("dataIo.ignored")}</option>
                  {p.header.map((h, i) => <option key={i} value={i}>{h || t("dataIo.columnN", { n: i + 1 })}</option>)}
                </select>
              </label>
            ))}
          </div>
        </fieldset>
        <p role="status" className="font-medium">{t("dataIo.summary", { total: p.total, valid: p.valid, errors: p.total - p.valid })}</p>
        <div className="max-h-72 overflow-auto rounded-md border border-border">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-surface-2"><tr><th className="p-2 text-left">{t("dataIo.lineCol")}</th><th className="p-2 text-left">{t("dataIo.status")}</th></tr></thead>
            <tbody>{p.rows.map((r) => (
              <tr key={r.line} className="border-t border-border">
                <td className="p-2 tabular-nums">{r.line}</td>
                <td className={cn("p-2", r.errors.length ? "text-danger" : "text-ok")}>{r.errors.length ? r.messages.join(" · ") : t("dataIo.ok")}</td>
              </tr>))}</tbody>
          </table>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => confirm()} disabled={pending || p.valid === 0}>{pending ? t("common.loading") : t("dataIo.importN", { n: p.valid })}</Button>
          <Button variant="ghost" onClick={() => { setP(undefined); setError(undefined); }}>{t("dataIo.otherFile")}</Button>
        </div>
      </>}
      {error && <p role="alert" className="text-danger">{t(error)}</p>}
      {error === "dataIo.err.alreadyImported" && p && (
        <Button variant="outline" onClick={() => confirm(true)} disabled={pending}>{t("dataIo.importAgain", { n: p.valid })}</Button>
      )}
    </div>
  );
}

function DepositFlow() {
  const t = useTranslations();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string }>();
  return (
    <form className="space-y-3 text-sm" action={(fd) => start(async () => {
      const r = await uploadInboxAction(fd);
      if (r?.ok) setMsg({ ok: true, text: t("dataIo.deposited", { n: Number(r.data?.created ?? 0), dup: Number(r.data?.duplicates ?? 0), skipped: Number(r.data?.skipped ?? 0) }) });
      else setMsg({ ok: false, text: t(r?.error ?? "errors.generic") });
    })}>
      <p className="text-muted">{t("dataIo.depositHelp")}</p>
      <label className="block"><span className="mb-1 block font-medium">{t("dataIo.files")}</span>
        <input name="files" type="file" multiple required accept=".pdf,.docx,.xlsx,.csv,.txt,.eml,.jpg,.jpeg,.png,.webp" className="block w-full text-sm" /></label>
      <Button type="submit" disabled={pending}>{pending ? t("common.loading") : t("dataIo.send")}</Button>
      {msg && <p role={msg.ok ? "status" : "alert"} className={msg.ok ? "text-ok" : "text-danger"}>{msg.text} {msg.ok && <Link href="/inbox" className="text-accent underline">{t("dataIo.openInbox")}</Link>}</p>}
    </form>
  );
}
