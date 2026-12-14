"use client";

import { ActionError, useRun } from "@/components/actions/use-run";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Camera } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert, Badge } from "@/components/ui/feedback";
import { Input, Select, Textarea } from "@/components/ui/field";
import { SidePanel } from "@/components/ui/side-panel";
import type { Option } from "@/components/records/record-form";
import {
  addInterventionEquipmentAction, addSignatureAction, authorizeInterventionAction, confirmEquipmentImportAction, deleteBioRowAction,
  generateReportAction, linkProjectEquipmentAction, previewEquipmentImportAction, setInterventionStatusAction, uploadEquipmentFileAction,
  uploadInterventionDocumentAction, uploadInterventionPhotoAction, type EquipmentPreview,
} from "@/lib/actions/biomedical";
import { EQUIPMENT_FIELDS, SIGNER_ROLES, type EquipmentMapping } from "@/lib/domain/biomedical";

/** Extrait le code équipement d'un contenu QR (URL …/b/CODE) ou d'une saisie. */
export function codeFromScan(text: string): string {
  const m = /\/b\/([A-Za-z0-9._%-]+)/.exec(text);
  return decodeURIComponent(m ? m[1]! : text).trim().toUpperCase();
}

type Detector = { detect: (src: HTMLVideoElement) => Promise<{ rawValue: string }[]> };

/** Scan QR par caméra (BarcodeDetector) ; repli explicite sur la saisie manuelle si non supporté. */
export function ScanButton({ onCode }: { onCode: (code: string) => void }) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (!open) return;
    let stream: MediaStream | null = null, stop = false;
    const Ctor = (globalThis as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
    (async () => {
      if (!Ctor || !navigator.mediaDevices?.getUserMedia) { setMsg(t("bio.scan.unsupported")); return; }
      const det = new Ctor({ formats: ["qr_code"] });
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (!video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        while (!stop) {
          const r = await det.detect(video.current).catch(() => []);
          if (r[0]?.rawValue) { onCode(codeFromScan(r[0].rawValue)); setOpen(false); break; }
          await new Promise((res) => setTimeout(res, 250));
        }
      } catch { setMsg(t("bio.scan.denied")); }
    })();
    return () => { stop = true; stream?.getTracks().forEach((tr) => tr.stop()); };
  }, [open, onCode, t]);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => { setMsg(null); setOpen(true); }} aria-label={t("bio.scan.button")} title={t("bio.scan.button")}>
        <Camera className="h-4 w-4" aria-hidden />
      </Button>
      <SidePanel open={open} onClose={() => setOpen(false)} title={t("bio.scan.button")}>
        {msg ? <Alert tone="warn">{msg}</Alert> : <video ref={video} className="w-full rounded bg-black" muted playsInline />}
      </SidePanel>
    </>
  );
}

/** Ajout d'un équipement par code (saisie ou scan) à une intervention ou à un projet. */
export function AddEquipmentByCode({ interventionId, projectId }: { interventionId?: string; projectId?: string }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  const [code, setCode] = useState("");
  const submit = (c: string) => c && run(() => (interventionId ? addInterventionEquipmentAction(interventionId, c) : linkProjectEquipmentAction(projectId!, c)), () => setCode(""));
  return (
    <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); submit(code); }}>
      <Input className="h-8 w-48 font-mono uppercase" value={code} onChange={(e) => setCode(e.target.value)} placeholder={t("bio.equipment.codePlaceholder")} aria-label={t("bio.equipment.codePlaceholder")} />
      <ScanButton onCode={(c) => { setCode(c); submit(c); }} />
      <Button type="submit" size="sm" variant="outline" disabled={pending || !code}>{t("common.add")}</Button>
      <ActionError state={state} />
    </form>
  );
}

export function BioDelete({ kind, id, extra, label }: { kind: Parameters<typeof deleteBioRowAction>[0]; id: string; extra?: string; label?: string }) {
  const t = useTranslations("common");
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex items-center gap-1">
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => { if (confirm(t("confirmDelete"))) run(() => deleteBioRowAction(kind, id, extra)); }}>{label ?? t("remove")}</Button>
      <ActionError state={state} />
    </span>
  );
}

export function InterventionStatusButtons({ id, status, canValidate }: { id: string; status: string; canValidate: boolean }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  const items: { label: string; to: string; variant: "accent" | "outline" | "ghost"; confirm?: boolean }[] = [];
  if (status === "brouillon") items.push({ label: t("bio.itv.finish"), to: "terminee", variant: "accent" });
  if (status === "terminee" && canValidate) items.push({ label: t("bio.itv.validate"), to: "validee", variant: "accent", confirm: true });
  if (status === "terminee") items.push({ label: t("bio.itv.reopen"), to: "brouillon", variant: "outline" });
  if (status === "brouillon" || status === "terminee") items.push({ label: t("bio.itv.cancel"), to: "annulee", variant: "ghost", confirm: true });
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {items.map((i) => (
        <Button key={i.to} size="sm" variant={i.variant} disabled={pending}
          onClick={() => { if (!i.confirm || confirm(t("bio.itv.confirm"))) run(() => setInterventionStatusAction(id, i.to)); }}>{i.label}</Button>
      ))}
      <ActionError state={state} />
    </span>
  );
}

export function AuthorizePanel({ id, current, signatory }: { id: string; current: string; signatory: string | null }) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const { pending, state, run } = useRun();
  const [form, setForm] = useState({ client_signatory: signatory ?? "", note: "" });
  return (
    <>
      <Button size="sm" variant={current === "autorisee" ? "outline" : "accent"} onClick={() => setOpen(true)}>{t("bio.itv.authDecide")}</Button>
      <SidePanel open={open} onClose={() => setOpen(false)} title={t("bio.itv.authTitle")}>
        <div className="space-y-3 text-sm">
          <p className="text-xs text-muted">{t("bio.itv.authHint")}</p>
          <label className="block space-y-1"><span className="font-medium">{t("fields.client_signatory")}</span>
            <Input value={form.client_signatory} onChange={(e) => setForm({ ...form, client_signatory: e.target.value })} maxLength={200} /></label>
          <label className="block space-y-1"><span className="font-medium">{t("fields.authorization_note")}</span>
            <Textarea value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} maxLength={2000} /></label>
          {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
          <div className="flex gap-2">
            <Button variant="accent" disabled={pending} onClick={() => run(() => authorizeInterventionAction(id, { decision: "autorisee", ...form }), () => setOpen(false))}>{t("bio.itv.authorize")}</Button>
            <Button variant="outline" disabled={pending} onClick={() => run(() => authorizeInterventionAction(id, { decision: "refusee", ...form }), () => setOpen(false))}>{t("bio.itv.refuse")}</Button>
          </div>
        </div>
      </SidePanel>
    </>
  );
}

/** Zone de signature tactile/souris → PNG. */
export function SignaturePad({ onChange }: { onChange: (png: string | null) => void }) {
  const t = useTranslations();
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const dirty = useRef(false);
  const pos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * e.currentTarget.width, ((e.clientY - r.top) / r.height) * e.currentTarget.height] as const;
  };
  const clear = () => {
    const c = ref.current!; c.getContext("2d")!.clearRect(0, 0, c.width, c.height); dirty.current = false; onChange(null);
  };
  return (
    <div className="space-y-1">
      <canvas ref={ref} width={480} height={180} aria-label={t("bio.itv.signHere")} role="img"
        className="w-full touch-none rounded border border-border bg-white" style={{ aspectRatio: "480 / 180" }}
        onPointerDown={(e) => { drawing.current = true; e.currentTarget.setPointerCapture(e.pointerId); const ctx = e.currentTarget.getContext("2d")!; const [x, y] = pos(e); ctx.beginPath(); ctx.moveTo(x, y); }}
        onPointerMove={(e) => {
          if (!drawing.current) return;
          const ctx = e.currentTarget.getContext("2d")!; const [x, y] = pos(e);
          ctx.lineWidth = 2.5; ctx.lineCap = "round"; ctx.strokeStyle = "#0b1f33"; ctx.lineTo(x, y); ctx.stroke(); dirty.current = true;
        }}
        onPointerUp={(e) => { drawing.current = false; if (dirty.current) onChange(e.currentTarget.toDataURL("image/png")); }} />
      <Button size="sm" variant="ghost" onClick={clear}>{t("bio.itv.clear")}</Button>
    </div>
  );
}

export function SignatureForm({ onSubmit, pending }: { onSubmit: (s: { signer_name: string; signer_role: (typeof SIGNER_ROLES)[number]; image_png: string }) => void; pending?: boolean }) {
  const t = useTranslations();
  const [name, setName] = useState("");
  const [role, setRole] = useState<(typeof SIGNER_ROLES)[number]>("client");
  const [png, setPng] = useState<string | null>(null);
  const [k, setK] = useState(0);
  return (
    <div className="space-y-2 text-sm">
      <div className="grid grid-cols-2 gap-2">
        <label className="block space-y-1"><span className="font-medium">{t("fields.signer_name")} *</span>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} /></label>
        <label className="block space-y-1"><span className="font-medium">{t("fields.signer_role")}</span>
          <Select value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
            {SIGNER_ROLES.map((r) => <option key={r} value={r}>{t(`enums.signerRole.${r}`)}</option>)}
          </Select></label>
      </div>
      <SignaturePad key={k} onChange={setPng} />
      <Button size="sm" disabled={pending || !name.trim() || !png} onClick={() => { onSubmit({ signer_name: name.trim(), signer_role: role, image_png: png! }); setName(""); setPng(null); setK(k + 1); }}>
        {t("bio.itv.sign")}
      </Button>
    </div>
  );
}

export function AddSignature({ interventionId }: { interventionId: string }) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const { pending, state, run } = useRun();
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>{t("bio.itv.sign")}</Button>
      <SidePanel open={open} onClose={() => setOpen(false)} title={t("bio.itv.signatures")}>
        <SignatureForm pending={pending} onSubmit={(s) => run(() => addSignatureAction(interventionId, s), () => setOpen(false))} />
        <ActionError state={state} />
      </SidePanel>
    </>
  );
}

export function PhotoUpload({ interventionId }: { interventionId: string }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  const formRef = useRef<HTMLFormElement>(null);
  return (
    <form ref={formRef} className="flex flex-wrap items-center gap-2" onSubmit={(e) => {
      e.preventDefault(); const fd = new FormData(e.currentTarget);
      run(() => uploadInterventionPhotoAction(interventionId, fd), () => formRef.current?.reset());
    }}>
      <Input type="file" name="file" accept="image/jpeg,image/png,image/webp" capture="environment" required className="h-9 max-w-64" aria-label={t("bio.itv.addPhoto")} />
      <Input name="caption" placeholder={t("bio.itv.caption")} aria-label={t("bio.itv.caption")} className="h-9 w-48" maxLength={300} />
      <Button type="submit" size="sm" variant="outline" disabled={pending}>{t("bio.itv.addPhoto")}</Button>
      <ActionError state={state} />
    </form>
  );
}

export function DocumentUpload({ interventionId }: { interventionId: string }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  const formRef = useRef<HTMLFormElement>(null);
  return (
    <form ref={formRef} className="flex flex-wrap items-center gap-2" onSubmit={(e) => {
      e.preventDefault(); const fd = new FormData(e.currentTarget);
      run(() => uploadInterventionDocumentAction(interventionId, fd), () => formRef.current?.reset());
    }}>
      <Input type="file" name="file" accept="application/pdf,.pdf" required className="h-9 max-w-64" aria-label={t("bio.itv.addDocument")} />
      <Input name="caption" placeholder={t("bio.itv.caption")} aria-label={t("bio.itv.caption")} className="h-9 w-48" maxLength={300} />
      <Button type="submit" size="sm" variant="outline" disabled={pending}>{t("bio.itv.addDocument")}</Button>
      <ActionError state={state} />
    </form>
  );
}

export function GenerateReport({ interventionId }: { interventionId: string }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex items-center gap-2">
      <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => generateReportAction(interventionId))}>{pending ? t("common.loading") : t("bio.itv.generate")}</Button>
      {state?.ok && state.data?.documentId && <a className="text-xs text-accent hover:underline" href={`/documents/${state.data.documentId}`}>{t("bio.itv.downloadPv", { n: state.data.reportNo ?? "" })}</a>}
      <ActionError state={state} />
    </span>
  );
}

/* ------------------------------------------------------------------ Import de parc */
export function EquipmentImport({ organizations, sites, projects, projectId }: { organizations: Option[]; sites: Option[]; projects: Option[]; projectId?: string }) {
  const t = useTranslations();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<EquipmentPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Record<string, string> | null>(null);
  const [pending, start] = useTransition();
  const [meta, setMeta] = useState({ organization_id: "", site_id: "", project_id: projectId ?? "" });
  const apply = (r: { ok: true; preview: EquipmentPreview } | { ok: false; error: string }) => { if (r.ok) { setPreview(r.preview); setError(null); } else setError(r.error); };
  const repreview = (o: { sheet?: string | null; headerRow?: number; mapping?: EquipmentMapping }) => preview && start(async () =>
    apply(await previewEquipmentImportAction(preview.documentId, { sheet: preview.sheet, headerRow: preview.headerRow, mapping: preview.mapping, ...o })));
  const close = () => { setOpen(false); setPreview(null); setError(null); };
  const fresh = preview?.lines.filter((l) => !l.existing && !l.warnings.includes("duplicateInFile")).length ?? 0;
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => { setResult(null); setOpen(true); }}>{t("bio.import.button")}</Button>
      {result && <span role="status" className="text-xs text-muted">{t("bio.import.result", { inserted: Number(result.inserted), duplicates: Number(result.duplicates), errors: Number(result.errors) })}</span>}
      <SidePanel open={open} onClose={close} title={t("bio.import.button")}>
        <div className="space-y-4 text-sm">
          {error && <Alert tone="danger">{t(error)}</Alert>}
          {!preview ? (
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); start(async () => apply(await uploadEquipmentFileAction(fd))); }}>
              <Input type="file" name="file" required accept=".xlsx,.csv" aria-label={t("bio.import.button")} />
              <p className="text-xs text-muted">{t("bio.import.hint")}</p>
              <Button type="submit" disabled={pending}>{t("bio.import.analyse")}</Button>
            </form>
          ) : (
            <form className="space-y-4" onSubmit={(e) => {
              e.preventDefault();
              start(async () => {
                const r = await confirmEquipmentImportAction(preview.documentId, { ...meta, sheet: preview.sheet, headerRow: preview.headerRow, mapping: preview.mapping });
                if (r?.ok) { setResult(r.data ?? null); close(); router.refresh(); } else setError(r?.error ?? "errors.generic");
              });
            }}>
              <p className="text-xs text-muted">{preview.filename}</p>
              <div className="grid grid-cols-2 gap-3">
                <label className="col-span-2 block space-y-1"><span className="font-medium">{t("fields.organization_id")}</span>
                  <Select value={meta.organization_id} onChange={(e) => setMeta({ ...meta, organization_id: e.target.value })}>
                    <option value="">—</option>{organizations.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select></label>
                <label className="block space-y-1"><span className="font-medium">{t("fields.site_id")}</span>
                  <Select value={meta.site_id} onChange={(e) => setMeta({ ...meta, site_id: e.target.value })}>
                    <option value="">—</option>{sites.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select></label>
                {!projectId && <label className="block space-y-1"><span className="font-medium">{t("fields.project_id")}</span>
                  <Select value={meta.project_id} onChange={(e) => setMeta({ ...meta, project_id: e.target.value })}>
                    <option value="">—</option>{projects.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select></label>}
                {preview.sheets.length > 1 && (
                  <label className="block space-y-1"><span className="font-medium">{t("business.import.sheet")}</span>
                    <Select value={preview.sheet} onChange={(e) => repreview({ sheet: e.target.value, headerRow: undefined, mapping: undefined })}>
                      {preview.sheets.map((s) => <option key={s} value={s}>{s}</option>)}</Select></label>
                )}
                <label className="block space-y-1"><span className="font-medium">{t("business.import.headerRow")}</span>
                  <Input type="number" min={1} value={preview.headerRow + 1} onChange={(e) => repreview({ headerRow: Math.max(0, Number(e.target.value) - 1), mapping: undefined })} /></label>
              </div>
              <fieldset className="grid grid-cols-2 gap-2">
                <legend className="mb-1 font-medium">{t("business.import.column")}</legend>
                {EQUIPMENT_FIELDS.map((f) => (
                  <label key={f} className="flex items-center gap-2 text-xs">
                    <span className="w-28 shrink-0">{t(`fields.${f}`)}</span>
                    <Select className="h-8 text-xs" value={preview.mapping[f] ?? ""} aria-label={t(`fields.${f}`)} onChange={(e) => {
                      const m = { ...preview.mapping };
                      if (e.target.value === "") delete m[f]; else m[f] = Number(e.target.value);
                      repreview({ mapping: m });
                    }}>
                      <option value="">{t("business.import.ignore")}</option>
                      {preview.header.map((h, i) => <option key={i} value={i}>{h || `#${i + 1}`}</option>)}
                    </Select>
                  </label>
                ))}
              </fieldset>
              <p className="font-medium">{t("bio.import.preview", { count: preview.total })}</p>
              {preview.total === 0 ? <Alert tone="warn">{t("bio.import.noLines")}</Alert> : (
                <div className="max-h-72 overflow-auto rounded border border-border">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-surface-2 text-left"><tr>
                      <th className="px-2 py-1">{t("business.import.row")}</th><th className="px-2 py-1">{t("fields.designation")}</th>
                      <th className="px-2 py-1">{t("fields.serial_number")}</th><th className="px-2 py-1">{t("fields.status")}</th>
                    </tr></thead>
                    <tbody>
                      {preview.lines.map((l) => (
                        <tr key={l.row} className="border-t border-border align-top">
                          <td className="px-2 py-1 text-muted">{l.row}</td>
                          <td className="px-2 py-1">{l.code ? <span className="font-mono text-muted">{l.code} </span> : null}{l.designation}
                            <span className="block text-muted">{[l.manufacturer, l.model, l.location].filter(Boolean).join(" · ")}</span>
                            {l.existing && <Badge tone="warn">{t(l.existing.endsWith("(archivé)") ? "bio.import.existingArchived" : "bio.import.existing", { code: l.existing.replace(/ \(archivé\)$/, "") })}</Badge>}
                            {l.warnings.map((w) => <span key={w} className="ml-1"><Badge tone={w === "duplicateInFile" ? "warn" : "info"}>{t(`bio.import.warn.${w}`)}</Badge></span>)}
                          </td>
                          <td className="px-2 py-1 font-mono">{l.serial_number ?? "—"}</td>
                          <td className="px-2 py-1">{t(`enums.equipmentStatus.${l.status}`)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <Button type="submit" disabled={pending || fresh === 0 && preview.total <= preview.lines.length}>{t("bio.import.confirm", { count: preview.total })}</Button>
            </form>
          )}
        </div>
      </SidePanel>
    </>
  );
}
