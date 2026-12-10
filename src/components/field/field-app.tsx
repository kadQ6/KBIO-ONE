"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { CloudOff, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { codeFromScan, ScanButton, SignatureForm } from "@/components/biomedical/bio-client";
import { Button } from "@/components/ui/button";
import { Alert, Badge, Card } from "@/components/ui/feedback";
import { Input, Select, Textarea } from "@/components/ui/field";
import { syncInterventionDraftAction, uploadInterventionPhotoAction } from "@/lib/actions/biomedical";
import { INTERVENTION_RESULTS, INTERVENTION_TYPES, interventionDraftSchema, type InterventionDraft } from "@/lib/domain/biomedical";
import { deleteDraft, listDrafts, putDraft, type LocalDraft, type LocalPhoto } from "./drafts-db";
import { localIsoDay } from "@/lib/domain/today";

export interface FieldProject { id: string; label: string; sites: { value: string; label: string }[] }

type M = NonNullable<InterventionDraft["measurements"]>[number];
type Rsv = NonNullable<InterventionDraft["reservations"]>[number];
type Att = NonNullable<InterventionDraft["attendees"]>[number];

const today = () => localIsoDay();
const uuid = () => crypto.randomUUID();
const blank = (projectId: string): InterventionDraft => ({
  client_uuid: uuid(), project_id: projectId, site_id: "", types: [], title: "", started_on: today(), ended_on: "", co_workers: "", work_done: "",
  result: "", recommendations: "", duration_hours: "", finished: false, equipment_codes: [], measurements: [], attendees: [], reservations: [], signatures: [],
});

/** Prépare la mise hors ligne : enregistre le service worker et met en cache la page et ses ressources. */
function useOfflineReady() {
  const [ready, setReady] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      if (!("serviceWorker" in navigator)) { setReady(false); return; }
      try {
        const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
        await navigator.serviceWorker.ready;
        const sw = reg.active ?? navigator.serviceWorker.controller;
        if (!sw) return;
        const urls = ["/field", ...performance.getEntriesByType("resource").map((e) => e.name).filter((n) => n.includes("/_next/static/"))];
        const ch = new MessageChannel();
        const done = new Promise<boolean>((res) => { ch.port1.onmessage = (m) => res(!!m.data?.ok); setTimeout(() => res(false), 15000); });
        sw.postMessage({ type: "precache", urls }, [ch.port2]);
        const ok = await done;
        if (alive) setReady(ok);
      } catch { if (alive) setReady(false); }
    })();
    return () => { alive = false; };
  }, []);
  return ready;
}

function useOnline() {
  const [on, setOn] = useState(true);
  useEffect(() => {
    const f = () => setOn(navigator.onLine);
    f(); window.addEventListener("online", f); window.addEventListener("offline", f);
    return () => { window.removeEventListener("online", f); window.removeEventListener("offline", f); };
  }, []);
  return on;
}

export function FieldApp({ userId, projects }: { userId: string; projects: FieldProject[] }) {
  const t = useTranslations();
  const router = useRouter();
  const ready = useOfflineReady();
  const online = useOnline();
  const [drafts, setDrafts] = useState<LocalDraft[]>([]);
  const [editing, setEditing] = useState<LocalDraft | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [log, setLog] = useState<{ tone: "ok" | "warn" | "danger"; text: string; href?: string }[]>([]);

  const reload = useCallback(async () => setDrafts(await listDrafts(userId)), [userId]);
  useEffect(() => { let alive = true; listDrafts(userId).then((d) => { if (alive) setDrafts(d); }); return () => { alive = false; }; }, [userId]);

  const startNew = () => setEditing({ client_uuid: "", user_id: userId, payload: blank(projects[0]?.id ?? ""), photos: [], updated_at: "", state: "draft" });

  const syncAll = async () => {
    setSyncing(true);
    const out: typeof log = [];
    for (const d of await listDrafts(userId)) {
      if (d.state === "conflict") continue;
      let r;
      try { r = await syncInterventionDraftAction(d.payload); } catch { out.push({ tone: "warn", text: t("field.offlineRetry") }); break; }
      if (r.status === "created" || r.status === "duplicate") {
        let photosOk = true;
        for (const p of d.photos) {
          const fd = new FormData(); fd.append("file", p.blob, p.name); fd.append("caption", p.caption);
          try { const pr = await uploadInterventionPhotoAction(r.id, fd); if (!pr?.ok) photosOk = false; } catch { photosOk = false; }
        }
        if (photosOk) await deleteDraft(d.client_uuid);
        else await putDraft({ ...d, state: "error", message: "field.photosPending", server_id: r.id });
        out.push({ tone: r.status === "created" ? "ok" : "warn", text: t(r.status === "created" ? "field.synced" : "field.duplicate", { code: r.code }), href: `/biomedical/interventions/${r.id}` });
      } else if (r.status === "conflict") {
        await putDraft({ ...d, state: "conflict", server_id: r.id });
        out.push({ tone: "danger", text: t("field.conflict", { code: r.code }), href: `/biomedical/interventions/${r.id}` });
      } else {
        const msg = r.error === "bio.sync.unknownCodes" ? t("field.unknownCodes", { codes: (r.codes ?? []).join(", ") }) : t(r.error);
        await putDraft({ ...d, state: "error", message: msg });
        out.push({ tone: "danger", text: `${d.payload.title} : ${msg}` });
      }
    }
    setLog(out); setSyncing(false); await reload(); router.refresh();
  };

  /** Conflit : conserver la saisie locale comme nouvelle intervention (nouvel identifiant). */
  const keepAsNew = async (d: LocalDraft) => {
    await deleteDraft(d.client_uuid);
    const id = uuid();
    await putDraft({ ...d, client_uuid: id, payload: { ...d.payload, client_uuid: id }, state: "draft", message: undefined, server_id: undefined, updated_at: new Date().toISOString() });
    await reload();
  };

  if (editing) return <DraftEditor draft={editing} projects={projects} online={online} pending={drafts.filter((d) => d.state !== "conflict").length} onClose={async () => { setEditing(null); await reload(); }} />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {!online && <Badge tone="warn"><CloudOff className="mr-1 inline h-3 w-3" aria-hidden />{t("field.offline")}</Badge>}
        {ready === true && <Badge tone="ok">{t("field.offlineReady")}</Badge>}
        {ready === false && <Badge tone="warn">{t("field.offlineNotReady")}</Badge>}
      </div>
      {projects.length === 0 && <Alert tone="info">{t("field.noProjects")}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button onClick={startNew} disabled={projects.length === 0}><Plus className="h-4 w-4" aria-hidden />{t("field.newDraft")}</Button>
        <Button variant="outline" onClick={syncAll} disabled={syncing || !online || drafts.filter((d) => d.state !== "conflict").length === 0}>
          <RefreshCw className="h-4 w-4" aria-hidden />{syncing ? t("field.syncing") : t("field.sync")}
        </Button>
      </div>
      {log.length > 0 && <ul className="space-y-1" role="status">{log.map((l, i) => (
        <li key={i}><Alert tone={l.tone}>{l.text}{l.href && <> · <Link href={l.href} className="underline">{t("common.open")}</Link></>}</Alert></li>))}</ul>}
      <section>
        <h2 className="mb-2 text-sm font-semibold">{t("field.drafts", { n: drafts.length })}</h2>
        {drafts.length === 0 ? <p className="text-sm text-muted">{t("field.noDrafts")}</p> : (
          <ul className="space-y-2">{drafts.map((d) => (
            <li key={d.client_uuid}>
              <Card className="flex flex-wrap items-center justify-between gap-2">
                <button type="button" className="text-left" onClick={() => setEditing(d)}>
                  <span className="font-medium">{d.payload.title || t("field.untitled")}</span>
                  <span className="block text-xs text-muted">{projects.find((p) => p.id === d.payload.project_id)?.label ?? ""} · {d.payload.started_on}
                    {d.payload.finished ? ` · ${t("field.finished")}` : ""} · {t("field.nEquipment", { n: d.payload.equipment_codes?.length ?? 0 })}</span>
                  {d.message && <span className="block text-xs text-danger">{d.message.startsWith("field.") ? t(d.message) : d.message}</span>}
                </button>
                <span className="flex items-center gap-1">
                  {d.state === "conflict" && <><Badge tone="danger">{t("field.conflictBadge")}</Badge>
                    <Button size="sm" variant="outline" onClick={() => keepAsNew(d)}>{t("field.keepAsNew")}</Button></>}
                  <Button size="sm" variant="ghost" aria-label={t("field.deleteDraft")} title={t("field.deleteDraft")}
                    onClick={async () => { if (confirm(t("field.confirmDelete"))) { await deleteDraft(d.client_uuid); await reload(); } }}><Trash2 className="h-4 w-4" aria-hidden /></Button>
                </span>
              </Card>
            </li>))}</ul>
        )}
      </section>
    </div>
  );
}

const STEPS = ["identification", "equipment", "work", "findings", "result"] as const;

function DraftEditor({ draft, projects, online, pending, onClose }: { draft: LocalDraft; projects: FieldProject[]; online: boolean; pending: number; onClose: () => void }) {
  const t = useTranslations();
  // Sur téléphone : une étape par écran (cibles 48 px, « Suivant ») ; sur grand écran : formulaire complet.
  const [step, setStep] = useState(0);
  const stepCls = (i: number) => (step === i ? "space-y-4" : "hidden space-y-4 md:block");
  const go = (i: number) => { setStep(i); window.scrollTo({ top: 0 }); };
  const [p, setP] = useState<InterventionDraft>(draft.payload);
  const [photos, setPhotos] = useState<LocalPhoto[]>(draft.photos);
  const [code, setCode] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const set = <K extends keyof InterventionDraft>(k: K, v: InterventionDraft[K]) => setP((x) => ({ ...x, [k]: v }));
  const sites = projects.find((x) => x.id === p.project_id)?.sites ?? [];
  const codes = p.equipment_codes ?? [];
  const addCode = (c: string) => { const v = codeFromScan(c); if (v && !codes.includes(v)) set("equipment_codes", [...codes, v]); setCode(""); };
  const list = <T,>(k: "measurements" | "reservations" | "attendees") => (p[k] ?? []) as T[];
  const upd = <T,>(k: "measurements" | "reservations" | "attendees", i: number, v: Partial<T>) => set(k, list<T>(k).map((x, j) => (j === i ? { ...x, ...v } : x)) as never);
  const del = (k: "measurements" | "reservations" | "attendees", i: number) => set(k, list(k).filter((_, j) => j !== i) as never);

  const save = async () => {
    const payload = { ...p, client_uuid: p.client_uuid || uuid() };
    const r = interventionDraftSchema.safeParse(payload);
    if (!r.success) { setErrors([...new Set(r.error.issues.map((i) => String(i.path[0])))]); return; }
    await putDraft({ ...draft, client_uuid: payload.client_uuid, payload, photos, updated_at: new Date().toISOString(), state: draft.state === "conflict" ? "conflict" : "draft", message: undefined });
    onClose();
  };
  const lbl = "block space-y-1 text-sm";
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">{p.title || t("field.newDraft")}</h2>
        <Button variant="ghost" size="sm" onClick={onClose} aria-label={t("common.close")}><X className="h-4 w-4" aria-hidden /></Button>
      </div>
      {!online && (
        <div className="flex items-center gap-2 rounded-md bg-warn/15 px-3 py-2 text-sm text-warn" role="status">
          <CloudOff className="h-4 w-4" aria-hidden />{t("field.offlineBanner", { n: pending })}
        </div>
      )}
      <div className="space-y-1.5 md:hidden">
        <p className="text-xs text-muted">{t("field.stepOf", { n: step + 1, total: STEPS.length })} · {t(`field.steps.${STEPS[step]}`)}</p>
        <div className="h-1.5 overflow-hidden rounded bg-surface-2" aria-hidden><div className="h-full bg-accent transition-all" style={{ width: `${((step + 1) / STEPS.length) * 100}%` }} /></div>
      </div>
      {errors.length > 0 && <Alert tone="danger">{t("field.invalid")} : {errors.map((e) => t(`fields.${e}`)).join(", ")}</Alert>}
      <div className={stepCls(0)}>
      <Card className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className={`${lbl} sm:col-span-2`}><span className="font-medium">{t("fields.project_id")} *</span>
          <Select id="fd-project" value={p.project_id} onChange={(e) => { set("project_id", e.target.value); set("site_id", ""); }}>
            {projects.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</Select></label>
        <label className={`${lbl} sm:col-span-2`}><span className="font-medium">{t("fields.title")} *</span>
          <Input id="fd-title" value={p.title} onChange={(e) => set("title", e.target.value)} maxLength={300} /></label>
        <fieldset className="sm:col-span-2"><legend className="mb-1 text-sm font-medium">{t("fields.types")} *</legend>
          <div className="flex flex-wrap gap-2">{INTERVENTION_TYPES.map((ty) => (
            <label key={ty} className="inline-flex items-center gap-1.5 rounded border border-border px-2 py-1 text-sm has-checked:border-accent has-checked:bg-accent/10">
              <input type="checkbox" checked={(p.types ?? []).includes(ty)} onChange={(e) => set("types", e.target.checked ? [...(p.types ?? []), ty] : (p.types ?? []).filter((x) => x !== ty))} />
              {t(`enums.interventionType.${ty}`)}</label>))}</div></fieldset>
        <label className={lbl}><span className="font-medium">{t("fields.site_id")}</span>
          <Select value={p.site_id ?? ""} onChange={(e) => set("site_id", e.target.value)}><option value="">—</option>
            {sites.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</Select></label>
        <label className={lbl}><span className="font-medium">{t("fields.co_workers")}</span>
          <Input value={p.co_workers ?? ""} onChange={(e) => set("co_workers", e.target.value)} /></label>
        <label className={lbl}><span className="font-medium">{t("fields.started_on")} *</span>
          <Input type="date" value={p.started_on} onChange={(e) => set("started_on", e.target.value)} /></label>
        <label className={lbl}><span className="font-medium">{t("fields.ended_on")}</span>
          <Input type="date" value={p.ended_on ?? ""} onChange={(e) => set("ended_on", e.target.value)} /></label>
      </Card>
      </div>

      <div className={stepCls(1)}>
      <Card className="space-y-2">
        <h3 className="text-sm font-semibold">{t("bio.itv.equipment")}</h3>
        <div className="flex flex-wrap items-center gap-2">
          <Input id="fd-code" className="h-9 w-48 font-mono uppercase" value={code} onChange={(e) => setCode(e.target.value)} placeholder={t("bio.equipment.codePlaceholder")}
            aria-label={t("bio.equipment.codePlaceholder")} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCode(code); } }} />
          <ScanButton onCode={addCode} />
          <Button size="sm" variant="outline" onClick={() => addCode(code)} disabled={!code}>{t("common.add")}</Button>
        </div>
        <p className="text-xs text-muted">{t("field.codesHint")}</p>
        <div className="flex flex-wrap gap-1">{codes.map((c) => (
          <span key={c} className="inline-flex items-center gap-1 rounded border border-border px-2 py-0.5 font-mono text-xs">{c}
            <button type="button" aria-label={`${t("common.remove")} ${c}`} onClick={() => set("equipment_codes", codes.filter((x) => x !== c))}><X className="h-3 w-3" aria-hidden /></button></span>))}</div>
      </Card>
      </div>

      <div className={stepCls(2)}>
      <Card className="space-y-2">
        <label className={lbl}><span className="font-medium">{t("fields.work_done")}</span>
          <Textarea id="fd-work" rows={4} value={p.work_done ?? ""} onChange={(e) => set("work_done", e.target.value)} /></label>
      </Card>

      <Card className="space-y-2">
        <div className="flex items-center justify-between"><h3 className="text-sm font-semibold">{t("bio.itv.measurements")}</h3>
          <Button size="sm" variant="outline" onClick={() => set("measurements", [...list<M>("measurements"), { label: "", value: "", unit: "", equipment_code: "", min_value: "", max_value: "", criterion_source: "" }])}>{t("common.add")}</Button></div>
        <p className="text-xs text-muted">{t("bio.itv.criterionHint")}</p>
        {list<M>("measurements").map((m, i) => (
          <div key={i} className="grid grid-cols-2 gap-2 rounded border border-border p-2 sm:grid-cols-4">
            <Input placeholder={t("fields.label")} aria-label={t("fields.label")} value={m.label} onChange={(e) => upd<M>("measurements", i, { label: e.target.value })} />
            <Input placeholder={t("fields.value")} aria-label={t("fields.value")} inputMode="decimal" value={m.value} onChange={(e) => upd<M>("measurements", i, { value: e.target.value })} />
            <Input placeholder={t("fields.unit")} aria-label={t("fields.unit")} value={m.unit ?? ""} onChange={(e) => upd<M>("measurements", i, { unit: e.target.value })} />
            <Select aria-label={t("fields.equipment_id")} value={m.equipment_code ?? ""} onChange={(e) => upd<M>("measurements", i, { equipment_code: e.target.value })}>
              <option value="">{t("fields.equipment_id")} —</option>{codes.map((c) => <option key={c} value={c}>{c}</option>)}</Select>
            <Input placeholder={t("fields.min_value")} aria-label={t("fields.min_value")} inputMode="decimal" value={m.min_value ?? ""} onChange={(e) => upd<M>("measurements", i, { min_value: e.target.value })} />
            <Input placeholder={t("fields.max_value")} aria-label={t("fields.max_value")} inputMode="decimal" value={m.max_value ?? ""} onChange={(e) => upd<M>("measurements", i, { max_value: e.target.value })} />
            <Input className="col-span-2" placeholder={t("fields.criterion_source")} aria-label={t("fields.criterion_source")} value={m.criterion_source ?? ""} onChange={(e) => upd<M>("measurements", i, { criterion_source: e.target.value })} />
            <Button size="sm" variant="ghost" onClick={() => del("measurements", i)}>{t("common.remove")}</Button>
          </div>))}
      </Card>
      </div>

      <div className={stepCls(3)}>
      <Card className="space-y-2">
        <div className="flex items-center justify-between"><h3 className="text-sm font-semibold">{t("bio.itv.reservations")}</h3>
          <Button size="sm" variant="outline" onClick={() => set("reservations", [...list<Rsv>("reservations"), { title: "", is_blocking: false, equipment_code: "", action_required: "" }])}>{t("common.add")}</Button></div>
        {list<Rsv>("reservations").map((r, i) => (
          <div key={i} className="grid grid-cols-1 gap-2 rounded border border-border p-2 sm:grid-cols-3">
            <Input className="sm:col-span-2" placeholder={t("fields.title")} aria-label={t("bio.itv.reservationTitle")} value={r.title} onChange={(e) => upd<Rsv>("reservations", i, { title: e.target.value })} />
            <Select aria-label={t("fields.equipment_id")} value={r.equipment_code ?? ""} onChange={(e) => upd<Rsv>("reservations", i, { equipment_code: e.target.value })}>
              <option value="">{t("fields.equipment_id")} —</option>{codes.map((c) => <option key={c} value={c}>{c}</option>)}</Select>
            <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={r.is_blocking} onChange={(e) => upd<Rsv>("reservations", i, { is_blocking: e.target.checked })} />{t("fields.is_blocking_hint")}</label>
            <Input placeholder={t("fields.action_required")} aria-label={t("fields.action_required")} value={r.action_required ?? ""} onChange={(e) => upd<Rsv>("reservations", i, { action_required: e.target.value })} />
            <Button size="sm" variant="ghost" onClick={() => del("reservations", i)}>{t("common.remove")}</Button>
          </div>))}
      </Card>

      {(p.types ?? []).includes("formation") && (
        <Card className="space-y-2">
          <div className="flex items-center justify-between"><h3 className="text-sm font-semibold">{t("bio.itv.attendees")}</h3>
            <Button size="sm" variant="outline" onClick={() => set("attendees", [...list<Att>("attendees"), { full_name: "", job_title: "", organization: "" }])}>{t("common.add")}</Button></div>
          {list<Att>("attendees").map((a, i) => (
            <div key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-4">
              <Input placeholder={t("fields.full_name")} aria-label={t("fields.full_name")} value={a.full_name} onChange={(e) => upd<Att>("attendees", i, { full_name: e.target.value })} />
              <Input placeholder={t("fields.job_title")} aria-label={t("fields.job_title")} value={a.job_title ?? ""} onChange={(e) => upd<Att>("attendees", i, { job_title: e.target.value })} />
              <Input placeholder={t("fields.organization")} aria-label={t("fields.organization")} value={a.organization ?? ""} onChange={(e) => upd<Att>("attendees", i, { organization: e.target.value })} />
              <Button size="sm" variant="ghost" onClick={() => del("attendees", i)}>{t("common.remove")}</Button>
            </div>))}
        </Card>
      )}

      <Card className="space-y-2">
        <h3 className="text-sm font-semibold">{t("bio.itv.photos")}</h3>
        <Input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" multiple aria-label={t("bio.itv.addPhoto")} onChange={(e) => {
          const files = [...(e.target.files ?? [])].filter((f) => f.size <= 10 * 1024 * 1024);
          setPhotos((x) => [...x, ...files.map((f) => ({ id: uuid(), blob: f as Blob, name: f.name, caption: "" }))]);
          e.target.value = "";
        }} />
        <ul className="space-y-1 text-sm">{photos.map((ph) => (
          <li key={ph.id} className="flex items-center gap-2"><span className="truncate">{ph.name}</span>
            <Input className="h-8 w-48" placeholder={t("bio.itv.caption")} aria-label={t("bio.itv.caption")} value={ph.caption} onChange={(e) => setPhotos((x) => x.map((y) => (y.id === ph.id ? { ...y, caption: e.target.value } : y)))} />
            <Button size="sm" variant="ghost" onClick={() => setPhotos((x) => x.filter((y) => y.id !== ph.id))}>{t("common.remove")}</Button></li>))}</ul>
      </Card>
      </div>

      <div className={stepCls(4)}>
      <Card className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <fieldset className="sm:col-span-2 md:hidden">
          <legend className="mb-2 text-sm font-medium">{t("fields.result")}</legend>
          <div className="grid grid-cols-3 gap-2">
            {INTERVENTION_RESULTS.map((r) => (
              <button key={r} type="button" aria-pressed={p.result === r} onClick={() => set("result", r)}
                className={`h-12 rounded-md border text-sm font-medium ${p.result === r ? "border-2 border-accent bg-accent/10" : "border-border bg-surface"}`}>{t(`field.resultShort.${r}`)}</button>
            ))}
          </div>
        </fieldset>
        <label className={`${lbl} hidden md:block`}><span className="font-medium">{t("fields.result")}</span>
          <Select id="fd-result" value={p.result ?? ""} onChange={(e) => set("result", e.target.value as InterventionDraft["result"])}><option value="">—</option>
            {INTERVENTION_RESULTS.map((r) => <option key={r} value={r}>{t(`enums.interventionResult.${r}`)}</option>)}</Select></label>
        <label className={lbl}><span className="font-medium">{t("fields.duration_hours")}</span>
          <Input inputMode="decimal" value={p.duration_hours ?? ""} onChange={(e) => set("duration_hours", e.target.value)} /></label>
        <label className={`${lbl} sm:col-span-2`}><span className="font-medium">{t("fields.recommendations")}</span>
          <Textarea rows={2} value={p.recommendations ?? ""} onChange={(e) => set("recommendations", e.target.value)} /></label>
        <label className="inline-flex items-center gap-2 text-sm sm:col-span-2"><input id="fd-finished" type="checkbox" checked={!!p.finished} onChange={(e) => set("finished", e.target.checked)} />{t("field.finishedHint")}</label>
      </Card>

      <Card className="space-y-2">
        <h3 className="text-sm font-semibold">{t("bio.itv.signatures")} ({(p.signatures ?? []).length})</h3>
        <ul className="text-xs text-muted">{(p.signatures ?? []).map((s, i) => <li key={i}>{s.signer_name} · {t(`enums.signerRole.${s.signer_role}`)}</li>)}</ul>
        <SignatureForm onSubmit={(s) => set("signatures", [...(p.signatures ?? []), { ...s, signed_at: new Date().toISOString() }])} />
      </Card>
      </div>

      <div className="sticky bottom-16 flex gap-2 bg-bg/90 py-2 md:hidden">
        {step > 0 && <Button variant="outline" className="h-12" onClick={() => go(step - 1)}>{t("field.previous")}</Button>}
        {step < STEPS.length - 1
          ? <Button className="h-12 flex-1 justify-center" onClick={() => go(step + 1)}>{t("field.next", { step: t(`field.steps.${STEPS[step + 1]}`) })}</Button>
          : <Button className="h-12 flex-1 justify-center" onClick={save}>{t("field.saveDraft")}</Button>}
      </div>
      <div className="sticky bottom-0 hidden gap-2 bg-bg/90 py-2 md:flex">
        <Button onClick={save}>{t("field.saveDraft")}</Button>
        <Button variant="outline" onClick={onClose}>{t("common.cancel")}</Button>
      </div>
    </div>
  );
}
