"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Alert, Badge } from "@/components/ui/feedback";
import { Input, Select, Textarea } from "@/components/ui/field";
import { SidePanel } from "@/components/ui/side-panel";
import type { Option } from "@/components/records/record-form";
import {
  autoMatchAction, changeOpportunityStageAction, confirmQuoteImportAction, convertOpportunityAction, createProposalVersionAction,
  deleteBusinessRowAction, previewQuoteImportAction, rfqSupplierStepAction, setMatchAction, uploadQuoteFileAction, validateProposalVersionAction,
  type ImportPreview,
} from "@/lib/actions/business";
import type { ActionState } from "@/lib/actions/result";
import { OPPORTUNITY_TRANSITIONS, STAGES_REQUIRING_REASON, type OpportunityStage } from "@/lib/domain/business";
import { IMPORT_FIELDS, type ImportField, type Mapping } from "@/lib/domain/quote-import";

function useRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [state, setState] = useState<ActionState>();
  const run = (fn: () => Promise<ActionState>, after?: (r: ActionState) => void) => start(async () => {
    const r = await fn();
    setState(r);
    if (r?.ok) { after?.(r); router.refresh(); }
  });
  return { pending, state, run };
}

function Err({ state }: { state: ActionState }) {
  const t = useTranslations();
  return state?.error ? <Alert tone="danger">{t(state.error)}</Alert> : null;
}

export function StageChanger({ oppId, stage, goDecision }: { oppId: string; stage: OpportunityStage; goDecision: string | null }) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<OpportunityStage | "">("");
  const [reason, setReason] = useState("");
  const [go, setGo] = useState(goDecision ?? "");
  const { pending, state, run } = useRun();
  const next = OPPORTUNITY_TRANSITIONS[stage];
  if (next.length === 0) return null;
  const needReason = target !== "" && STAGES_REQUIRING_REASON.includes(target);
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>{t("business.changeStage")}</Button>
      <SidePanel open={open} onClose={() => setOpen(false)} title={t("business.changeStage")}>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (target) run(() => changeOpportunityStageAction(oppId, target, reason, stage === "go_nogo" ? go : null), () => setOpen(false)); }}>
          <Err state={state} />
          <label className="block space-y-1 text-sm">
            <span className="font-medium">{t("fields.stage")} *</span>
            <Select required value={target} onChange={(e) => setTarget(e.target.value as OpportunityStage)}>
              <option value="">—</option>
              {next.map((s) => <option key={s} value={s}>{t(`enums.opportunityStage.${s}`)}</option>)}
            </Select>
          </label>
          {stage === "go_nogo" && (
            <label className="block space-y-1 text-sm">
              <span className="font-medium">{t("fields.go_decision")}</span>
              <Select value={go} onChange={(e) => setGo(e.target.value)}>
                <option value="">—</option>
                <option value="go">{t("enums.goDecision.go")}</option>
                <option value="nogo">{t("enums.goDecision.nogo")}</option>
              </Select>
            </label>
          )}
          <label className="block space-y-1 text-sm">
            <span className="font-medium">{t("projects.transitionReason")}{needReason ? " *" : ""}</span>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} required={needReason} />
          </label>
          <Button type="submit" disabled={pending || !target}>{t("common.save")}</Button>
        </form>
      </SidePanel>
    </>
  );
}

export function ConvertButton({ oppId }: { oppId: string }) {
  const t = useTranslations();
  const router = useRouter();
  const { pending, state, run } = useRun();
  return (
    <div className="space-y-2">
      <Err state={state} />
      <Button variant="accent" size="sm" disabled={pending}
        onClick={() => run(() => convertOpportunityAction(oppId), (r) => router.push(`/projects/${r?.data?.projectId}`))}>{t("business.convert")}</Button>
    </div>
  );
}

export function RowDelete({ kind, id }: { kind: "requirement" | "quoteLine" | "proposalLine" | "rfqSupplier"; id: string }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex items-center gap-1">
      {state?.error && <span className="text-xs text-danger">{t(state.error)}</span>}
      <button type="button" disabled={pending} aria-label={t("common.delete")} title={t("common.delete")}
        onClick={() => { if (confirm(t("common.confirmDelete"))) run(() => deleteBusinessRowAction(kind, id)); }}
        className="rounded px-1.5 text-muted hover:bg-danger/10 hover:text-danger">×</button>
    </span>
  );
}

export function SupplierSteps({ id, status }: { id: string; status: string }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  const steps: { step: "sent" | "remind" | "replied" | "declined"; label: string; show: boolean }[] = [
    { step: "sent", label: t("business.markSent"), show: status === "a_envoyer" },
    { step: "remind", label: t("business.remind"), show: status === "envoyee" || status === "relancee" },
    { step: "replied", label: t("enums.rfqSupplierStatus.repondu"), show: status !== "repondu" && status !== "decline" && status !== "a_envoyer" },
    { step: "declined", label: t("enums.rfqSupplierStatus.decline"), show: status !== "repondu" && status !== "decline" },
  ];
  return (
    <span className="inline-flex flex-wrap gap-1">
      {state?.error && <span className="text-xs text-danger">{t(state.error)}</span>}
      {steps.filter((s) => s.show).map((s) => (
        <Button key={s.step} size="sm" variant="ghost" disabled={pending} onClick={() => run(() => rfqSupplierStepAction(id, s.step))}>{s.label}</Button>
      ))}
    </span>
  );
}

export function AutoMatchButton({ oppId }: { oppId: string }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex items-center gap-2">
      <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => autoMatchAction(oppId))}>{t("business.compare.autoMatch")}</Button>
      {state?.ok && <span className="text-xs text-muted" role="status">{t("business.compare.autoMatchDone", { count: Number(state.data?.count ?? 0) })}</span>}
      {state?.error && <span className="text-xs text-danger">{t(state.error)}</span>}
    </span>
  );
}

export function MatchControls({ lineId, matched, validated, requirementId, requirements }: {
  lineId: string; matched: boolean; validated: boolean; requirementId: string | null; requirements: Option[];
}) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {matched && !validated && <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => setMatchAction(lineId, "validate"))}>{t("business.compare.validate")}</Button>}
      {matched && <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => setMatchAction(lineId, "reject"))}>{t("business.compare.reject")}</Button>}
      <Select aria-label={t("business.compare.matchTo")} className="h-8 max-w-48 text-xs" disabled={pending} value=""
        onChange={(e) => { if (e.target.value) run(() => setMatchAction(lineId, "assign", e.target.value)); }}>
        <option value="">{t("business.compare.matchTo")}</option>
        {requirements.filter((r) => r.value !== requirementId).map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
      </Select>
      {state?.error && <span className="text-xs text-danger">{t(state.error)}</span>}
    </span>
  );
}

export function NewVersionButtons({ oppId, hasVersions, canBest }: { oppId: string; hasVersions: boolean; canBest: boolean }) {
  const t = useTranslations();
  const router = useRouter();
  const { pending, state, run } = useRun();
  const go = (mode: "empty" | "copy" | "best") => run(() => createProposalVersionAction(oppId, mode), (r) => router.replace(`?tab=offre&v=${r?.data?.id}`));
  return (
    <div className="flex flex-wrap items-center gap-2">
      {canBest && <Button size="sm" disabled={pending} onClick={() => go("best")}>{t("business.offer.createFromBest")}</Button>}
      {hasVersions && <Button size="sm" variant="outline" disabled={pending} onClick={() => go("copy")}>{t("business.offer.createCopy")}</Button>}
      <Button size="sm" variant="outline" disabled={pending} onClick={() => go("empty")}>{t("business.offer.create")}</Button>
      <Err state={state} />
    </div>
  );
}

export function ValidateVersionButton({ versionId }: { versionId: string }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex flex-col gap-1">
      <Button size="sm" variant="accent" disabled={pending} onClick={() => run(() => validateProposalVersionAction(versionId))}>{t("business.offer.validate")}</Button>
      <Err state={state} />
    </span>
  );
}

export function CopyDraft({ text }: { text: string }) {
  const t = useTranslations();
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-2">
      <Textarea readOnly value={text} rows={12} className="font-mono text-xs" aria-label={t("business.compare.draft")} />
      <Button size="sm" variant="outline" onClick={async () => { await navigator.clipboard.writeText(text); setCopied(true); }}>
        {copied ? t("common.copied") : t("common.copy")}
      </Button>
    </div>
  );
}

/** Import de devis en deux étapes : dépôt → aperçu/correction du mapping → création. */
export function QuoteImport({ oppId, suppliers, rfqs, defaultCurrency }: { oppId: string; suppliers: Option[]; rfqs: Option[]; defaultCurrency: string }) {
  const t = useTranslations();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [meta, setMeta] = useState({ supplier_org_id: "", currency: defaultCurrency, quote_ref: "", quote_date: "", rfq_id: "" });

  const apply = (r: { ok: true; preview: ImportPreview } | { ok: false; error: string }) => {
    if (r.ok) { setPreview(r.preview); setError(null); } else setError(r.error);
  };
  const repreview = (o: { sheet?: string | null; headerRow?: number; mapping?: Mapping }) => preview && start(async () => {
    apply(await previewQuoteImportAction(preview.documentId, { sheet: preview.sheet, headerRow: preview.headerRow, mapping: preview.mapping, ...o }));
  });
  const close = () => { setOpen(false); setPreview(null); setError(null); };

  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>{t("business.importQuote")}</Button>
      <SidePanel open={open} onClose={close} title={t("business.import.title")}>
        <div className="space-y-4 text-sm">
          {error && <Alert tone="danger">{t(error)}</Alert>}
          {!preview ? (
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); start(async () => apply(await uploadQuoteFileAction(oppId, fd))); }}>
              <label className="block space-y-1">
                <span className="font-medium">{t("business.import.file")}</span>
                <Input type="file" name="file" required accept=".xlsx,.csv,.pdf" />
              </label>
              <Button type="submit" disabled={pending}>{t("business.import.upload")}</Button>
            </form>
          ) : (
            <form className="space-y-4" onSubmit={(e) => {
              e.preventDefault();
              start(async () => {
                const r = await confirmQuoteImportAction(oppId, preview.documentId, { ...meta, sheet: preview.sheet, headerRow: preview.headerRow, mapping: preview.mapping });
                if (r?.ok) { close(); router.refresh(); } else setError(r?.error ?? "errors.generic");
              });
            }}>
              <p className="text-xs text-muted">{preview.filename}</p>
              {preview.kind === "pdf" && <Alert tone="info">{t("business.import.pdfNotSupported")}</Alert>}
              <div className="grid grid-cols-2 gap-3">
                <label className="col-span-2 block space-y-1">
                  <span className="font-medium">{t("fields.supplier_org_id")} *</span>
                  <Select required value={meta.supplier_org_id} onChange={(e) => setMeta({ ...meta, supplier_org_id: e.target.value })}>
                    <option value="">—</option>
                    {suppliers.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                  </Select>
                </label>
                <label className="block space-y-1"><span className="font-medium">{t("fields.currency")} *</span>
                  <Input required maxLength={3} value={meta.currency} onChange={(e) => setMeta({ ...meta, currency: e.target.value.toUpperCase() })} /></label>
                <label className="block space-y-1"><span className="font-medium">{t("fields.quote_ref")}</span>
                  <Input value={meta.quote_ref} onChange={(e) => setMeta({ ...meta, quote_ref: e.target.value })} /></label>
                <label className="block space-y-1"><span className="font-medium">{t("fields.quote_date")}</span>
                  <Input type="date" value={meta.quote_date} onChange={(e) => setMeta({ ...meta, quote_date: e.target.value })} /></label>
                {rfqs.length > 0 && (
                  <label className="block space-y-1"><span className="font-medium">{t("fields.rfq_id")}</span>
                    <Select value={meta.rfq_id} onChange={(e) => setMeta({ ...meta, rfq_id: e.target.value })}>
                      <option value="">—</option>{rfqs.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                    </Select></label>
                )}
              </div>
              {preview.kind !== "pdf" && (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    {preview.sheets.length > 1 && (
                      <label className="block space-y-1"><span className="font-medium">{t("business.import.sheet")}</span>
                        <Select value={preview.sheet ?? ""} onChange={(e) => repreview({ sheet: e.target.value, headerRow: undefined, mapping: undefined })}>
                          {preview.sheets.map((s) => <option key={s} value={s}>{s}</option>)}
                        </Select></label>
                    )}
                    <label className="block space-y-1"><span className="font-medium">{t("business.import.headerRow")}</span>
                      <Input type="number" min={1} value={preview.headerRow + 1} onChange={(e) => repreview({ headerRow: Math.max(0, Number(e.target.value) - 1), mapping: undefined })} /></label>
                  </div>
                  <fieldset className="grid grid-cols-2 gap-2">
                    <legend className="mb-1 font-medium">{t("business.import.column")}</legend>
                    {IMPORT_FIELDS.map((f: ImportField) => (
                      <label key={f} className="flex items-center gap-2 text-xs">
                        <span className="w-24 shrink-0">{t(`business.import.fieldsMap.${f}`)}</span>
                        <Select className="h-8 text-xs" value={preview.mapping[f] ?? ""} onChange={(e) => {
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
                  <p className="font-medium">{t("business.import.preview", { count: preview.total })}</p>
                  {preview.total === 0 ? <Alert tone="warn">{t("business.import.noLines")}</Alert> : (
                    <div className="max-h-72 overflow-auto rounded border border-border">
                      <table className="w-full text-xs">
                        <thead className="sticky top-0 bg-surface-2 text-left"><tr>
                          <th className="px-2 py-1">{t("business.import.row")}</th><th className="px-2 py-1">{t("fields.designation")}</th>
                          <th className="px-2 py-1 text-right">{t("fields.quantity")}</th><th className="px-2 py-1 text-right">{t("fields.unit_price")}</th>
                          <th className="px-2 py-1">{t("business.import.confidence")}</th>
                        </tr></thead>
                        <tbody>
                          {preview.lines.map((l) => (
                            <tr key={l.line_no} className="border-t border-border align-top">
                              <td className="px-2 py-1 text-muted">{l.provenance.row}</td>
                              <td className="px-2 py-1">{l.reference ? <span className="font-mono text-muted">{l.reference} </span> : null}{l.designation}
                                {l.warnings.map((w) => <span key={w} className="ml-1"><Badge tone="warn">{t(`business.import.warnings.${w}`)}</Badge></span>)}
                                {l.is_option && <span className="ml-1"><Badge tone="info">{t("fields.is_option")}</Badge></span>}</td>
                              <td className="px-2 py-1 text-right">{l.quantity}</td>
                              <td className="px-2 py-1 text-right">{l.unit_price}</td>
                              <td className="px-2 py-1">{Math.round(l.confidence * 100)} %</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
              <div className="flex gap-2">
                <Button type="submit" disabled={pending || !meta.supplier_org_id || (preview.kind !== "pdf" && preview.total === 0)}>
                  {preview.kind === "pdf" ? t("common.save") : t("business.import.confirm", { count: preview.total })}
                </Button>
                <Button variant="ghost" onClick={close}>{t("common.cancel")}</Button>
              </div>
            </form>
          )}
        </div>
      </SidePanel>
    </>
  );
}
