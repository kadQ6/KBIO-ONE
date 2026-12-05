"use client";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/field";
import type { Option } from "@/components/records/record-form";
import {
  deleteGmaoRowAction, releasePartReservationAction, interventionFromWorkOrderAction, interventionFromWorkshopAction, setWorkshopStatusAction, transferStockAction, setChecklistResultAction, setProjectSiteAction, setWorkOrderStatusAction, startChecklistAction,
  type GmaoDeletable, uploadModelDocumentAction,
} from "@/lib/actions/gmao";
import type { ActionState } from "@/lib/actions/result";
import { MODEL_DOC_TYPES, WORKSHOP_OUTCOMES, WORKSHOP_TRANSITIONS, WO_TRANSITIONS, type WorkshopStatus, type WoStatus } from "@/lib/domain/gmao";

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
  return state?.error ? <span className="text-xs text-danger" role="alert">{t(state.error)}</span> : null;
}

/** Actions d'une demande / OT : transitions autorisées ; résolution et rejet demandent un texte ; création de l'intervention. */
export function WorkOrderActions({ id, status, hasIntervention }: { id: string; status: WoStatus; hasIntervention: boolean }) {
  const t = useTranslations("gmao.wo");
  const router = useRouter();
  const { pending, state, run } = useRun();
  const [ask, setAsk] = useState<"resolu" | "rejete" | null>(null);
  const [text, setText] = useState("");
  const next = WO_TRANSITIONS[status];
  if (ask) {
    const label = t(ask === "resolu" ? "resolution" : "rejectReason");
    return (
      <form className="flex min-w-64 flex-col gap-1" onSubmit={(e) => { e.preventDefault(); run(() => setWorkOrderStatusAction(id, ask, text), () => { setAsk(null); setText(""); }); }}>
        <Textarea rows={2} required value={text} onChange={(e) => setText(e.target.value)} aria-label={label} placeholder={label} />
        <span className="flex gap-1">
          <Button type="submit" size="sm" variant="outline" disabled={pending || !text.trim()}>{t(`to.${ask}`)}</Button>
          <Button size="sm" variant="ghost" onClick={() => setAsk(null)}>{t("cancel")}</Button>
        </span>
        <Err state={state} />
      </form>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-1">
      {!hasIntervention && ["demande", "planifie", "en_cours"].includes(status) && (
        <Button size="sm" variant="outline" disabled={pending}
          onClick={() => run(() => interventionFromWorkOrderAction(id), (r) => { if (r?.data?.id) router.push(`/biomedical/interventions/${r.data.id}`); })}>{t("createItv")}</Button>
      )}
      {next.map((s) => (
        <Button key={s} size="sm" variant="ghost" disabled={pending}
          onClick={() => (s === "resolu" || s === "rejete" ? setAsk(s) : run(() => setWorkOrderStatusAction(id, s)))}>{t(`to.${s}`)}</Button>
      ))}
      <Err state={state} />
    </span>
  );
}

export function GmaoDelete({ kind, id }: { kind: GmaoDeletable; id: string }) {
  const t = useTranslations("common");
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex items-center gap-1">
      <button type="button" disabled={pending} aria-label={t("delete")} title={t("delete")}
        onClick={() => { if (confirm(t("confirmDelete"))) run(() => deleteGmaoRowAction(kind, id)); }}
        className="rounded px-1.5 text-muted hover:bg-danger/10 hover:text-danger">×</button>
      <Err state={state} />
    </span>
  );
}

export function ProjectSiteLink({ projectId, sites }: { projectId: string; sites: Option[] }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  const [site, setSite] = useState("");
  return (
    <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (site) run(() => setProjectSiteAction(projectId, site, true), () => setSite("")); }}>
      <Select className="h-8 w-56" value={site} onChange={(e) => setSite(e.target.value)} aria-label={t("gmao.sites.add")}>
        <option value="">{t("gmao.sites.choose")}</option>
        {sites.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
      </Select>
      <Button type="submit" size="sm" variant="outline" disabled={pending || !site}>{t("gmao.sites.add")}</Button>
      <Err state={state} />
    </form>
  );
}

export function ProjectSiteUnlink({ projectId, siteId }: { projectId: string; siteId: string }) {
  const t = useTranslations("common");
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex items-center gap-1">
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => setProjectSiteAction(projectId, siteId, false))}>{t("remove")}</Button>
      <Err state={state} />
    </span>
  );
}

/** Démarre une checklist à partir d'un protocole de la base (équipement de l'intervention optionnel). */
export function StartChecklist({ interventionId, protocols, equipment }: { interventionId: string; protocols: Option[]; equipment: Option[] }) {
  const t = useTranslations("gmao.ref");
  const { pending, state, run } = useRun();
  const [protocol, setProtocol] = useState("");
  const [eq, setEq] = useState("");
  if (protocols.length === 0) return <span className="text-xs text-muted">{t("noProtocol")}</span>;
  return (
    <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (protocol) run(() => startChecklistAction(interventionId, protocol, eq || null), () => { setProtocol(""); setEq(""); }); }}>
      <Select className="h-8 w-60" value={protocol} onChange={(e) => setProtocol(e.target.value)} aria-label={t("protocol")}>
        <option value="">{t("chooseProtocol")}</option>
        {protocols.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </Select>
      {equipment.length > 0 && (
        <Select className="h-8 w-52" value={eq} onChange={(e) => setEq(e.target.value)} aria-label={t("equipment")}>
          <option value="">{t("allEquipment")}</option>
          {equipment.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </Select>
      )}
      <Button type="submit" size="sm" variant="outline" disabled={pending || !protocol}>{t("startChecklist")}</Button>
      <Err state={state} />
    </form>
  );
}

type CheckItem = { id: string; kind: string; outcome: string | null; value: string | null; comment: string | null; hasCriterion: boolean };
/** Saisie d'un point de checklist : constat (OK / NOK / N.A.) ou valeur mesurée (conformité calculée si critère), commentaire. */
export function ChecklistItemForm({ item }: { item: CheckItem }) {
  const t = useTranslations("gmao.ref");
  const { pending, state, run } = useRun();
  const [outcome, setOutcome] = useState(item.outcome ?? "");
  const [value, setValue] = useState(item.value ?? "");
  const [comment, setComment] = useState(item.comment ?? "");
  const auto = item.kind === "mesure" && item.hasCriterion;
  return (
    <form className="flex flex-wrap items-center gap-1" onSubmit={(e) => { e.preventDefault(); run(() => setChecklistResultAction(item.id, { outcome: outcome || null, value: value || null, comment: comment || null })); }}>
      {item.kind === "mesure" && <Input className="h-8 w-24" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} aria-label={t("value")} placeholder={t("value")} />}
      <Select className="h-8 w-28" value={auto ? (outcome === "na" ? "na" : "") : outcome} onChange={(e) => setOutcome(e.target.value)} aria-label={t("outcome")}>
        <option value="">{auto ? t("auto") : "—"}</option>
        {(auto ? ["na"] : ["ok", "nok", "na"]).map((o) => <option key={o} value={o}>{t(`outcomes.${o}`)}</option>)}
      </Select>
      <Input className="h-8 w-44" value={comment} onChange={(e) => setComment(e.target.value)} aria-label={t("comment")} placeholder={t("comment")} />
      <Button type="submit" size="sm" variant="ghost" disabled={pending}>{t("save")}</Button>
      <Err state={state} />
    </form>
  );
}

/** Transfert de pièces entre le magasin de la base et un autre magasin (central ou autre base). */
export function StockTransfer({ projectId, parts, stores, today }: { projectId: string; parts: Option[]; stores: Option[]; today: string }) {
  const t = useTranslations("gmao.stock");
  const { pending, state, run } = useRun();
  const [open, setOpen] = useState(false);
  const [part, setPart] = useState("");
  const [dir, setDir] = useState<"in" | "out">("in");
  const [other, setOther] = useState("");
  const [qty, setQty] = useState("");
  const [day, setDay] = useState(today);
  if (!open) return <Button size="sm" variant="outline" onClick={() => setOpen(true)}>{t("transfer")}</Button>;
  const otherStore = other || null;
  return (
    <form className="flex w-full flex-wrap items-end gap-2 rounded border border-border p-2" aria-label={t("transfer")}
      onSubmit={(e) => { e.preventDefault(); run(() => transferStockAction({ part_id: part, from: dir === "in" ? otherStore : projectId, to: dir === "in" ? projectId : otherStore, quantity: qty, moved_on: day }),
        () => { setOpen(false); setPart(""); setQty(""); }); }}>
      <label className="flex flex-col text-xs">{t("part")}
        <Select className="h-8 w-56" required value={part} onChange={(e) => setPart(e.target.value)}>
          <option value="">—</option>{parts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </Select></label>
      <label className="flex flex-col text-xs">{t("direction")}
        <Select className="h-8 w-44" value={dir} onChange={(e) => setDir(e.target.value as "in" | "out")}>
          <option value="in">{t("in")}</option><option value="out">{t("out")}</option>
        </Select></label>
      <label className="flex flex-col text-xs">{t(dir === "in" ? "fromStore" : "toStore")}
        <Select className="h-8 w-56" value={other} onChange={(e) => setOther(e.target.value)}>
          <option value="">{t("central")}</option>{stores.filter((o) => o.value !== projectId).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </Select></label>
      <label className="flex flex-col text-xs">{t("quantity")}<Input className="h-8 w-24" required inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} /></label>
      <label className="flex flex-col text-xs">{t("date")}<Input className="h-8 w-40" type="date" required value={day} onChange={(e) => setDay(e.target.value)} /></label>
      <Button type="submit" size="sm" disabled={pending || !part || !qty}>{t("doTransfer")}</Button>
      <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>{t("cancel")}</Button>
      <Err state={state} />
    </form>
  );
}

/** Actions d'un passage atelier : étapes autorisées, sortie (issue, date, remis à), intervention liée. */
export function WorkshopActions({ id, status, hasIntervention, today }: { id: string; status: WorkshopStatus; hasIntervention: boolean; today: string }) {
  const t = useTranslations("gmao.workshop");
  const te = useTranslations("enums");
  const router = useRouter();
  const { pending, state, run } = useRun();
  const [exit, setExit] = useState(false);
  const [outcome, setOutcome] = useState("repare");
  const [day, setDay] = useState(today);
  const [to, setTo] = useState("");
  if (exit) {
    return (
      <form className="flex flex-wrap items-end justify-end gap-1" onSubmit={(e) => { e.preventDefault(); run(() => setWorkshopStatusAction(id, "sorti", { outcome, released_on: day, returned_to: to || null }), () => setExit(false)); }}>
        <Select className="h-8 w-36" value={outcome} onChange={(e) => setOutcome(e.target.value)} aria-label={t("outcome")}>
          {WORKSHOP_OUTCOMES.map((o) => <option key={o} value={o}>{te(`workshopOutcome.${o}`)}</option>)}
        </Select>
        <Input className="h-8 w-36" type="date" value={day} onChange={(e) => setDay(e.target.value)} aria-label={t("releasedOn")} />
        <Input className="h-8 w-36" value={to} onChange={(e) => setTo(e.target.value)} aria-label={t("returnedTo")} placeholder={t("returnedTo")} />
        <Button type="submit" size="sm" variant="outline" disabled={pending}>{t("confirmExit")}</Button>
        <Button size="sm" variant="ghost" onClick={() => setExit(false)}>{t("cancel")}</Button>
        <Err state={state} />
      </form>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-1">
      {!hasIntervention && status !== "sorti" && (
        <Button size="sm" variant="outline" disabled={pending}
          onClick={() => run(() => interventionFromWorkshopAction(id), (r) => { if (r?.data?.id) router.push(`/biomedical/interventions/${r.data.id}`); })}>{t("createItv")}</Button>
      )}
      {WORKSHOP_TRANSITIONS[status].map((s) => (
        <Button key={s} size="sm" variant="ghost" disabled={pending} onClick={() => (s === "sorti" ? setExit(true) : run(() => setWorkshopStatusAction(id, s)))}>{t(`to.${s}`)}</Button>
      ))}
      <Err state={state} />
    </span>
  );
}

/** Ajout d'un document technique à un modèle (fabricant + modèle ; « tous modèles » possible). */
export function ModelDocUpload({ manufacturer, model }: { manufacturer: string; model: string | null }) {
  const t = useTranslations("gmao.docs");
  const te = useTranslations("enums.modelDocType");
  const { pending, state, run } = useRun();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLFormElement>(null);
  if (!open) return <Button size="sm" variant="outline" onClick={() => setOpen(true)}>{t("add")}</Button>;
  return (
    <form ref={ref} aria-label={t("addFor", { model: [manufacturer, model].filter(Boolean).join(" ") })} className="mt-2 flex w-full flex-wrap items-end gap-2 rounded border border-border p-2"
      onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); run(() => uploadModelDocumentAction(fd), () => { ref.current?.reset(); setOpen(false); }); }}>
      <input type="hidden" name="manufacturer" value={manufacturer} />
      <label className="flex flex-col text-xs">{t("file")}
        <Input type="file" name="file" required className="h-9 max-w-64" accept=".pdf,.docx,.xlsx,.csv,.txt,image/jpeg,image/png,image/webp" /></label>
      <label className="flex flex-col text-xs">{t("type")}
        <Select name="doc_type" className="h-9 w-48" defaultValue="manuel_service">{MODEL_DOC_TYPES.map((d) => <option key={d} value={d}>{te(d)}</option>)}</Select></label>
      <label className="flex flex-col text-xs">{t("title")}<Input name="title" className="h-9 w-56" maxLength={300} /></label>
      <label className="flex flex-col text-xs">{t("revision")}<Input name="revision" className="h-9 w-20" maxLength={30} /></label>
      <label className="flex flex-col text-xs">{t("scope")}
        <Select name="model" className="h-9 w-48" defaultValue={model ?? ""}>
          {model ? <option value={model}>{model}</option> : null}<option value="">{t("allModels")}</option>
        </Select></label>
      <Button type="submit" size="sm" disabled={pending}>{t("upload")}</Button>
      <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>{t("cancel")}</Button>
      <Err state={state} />
    </form>
  );
}

/** Libération du reliquat d'une réservation de pièces. */
export function ReleaseReservation({ id }: { id: string }) {
  const t = useTranslations("gmao.resv");
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex items-center gap-1">
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => { if (confirm(t("confirmRelease"))) run(() => releasePartReservationAction(id)); }}>{t("release")}</Button>
      <Err state={state} />
    </span>
  );
}
