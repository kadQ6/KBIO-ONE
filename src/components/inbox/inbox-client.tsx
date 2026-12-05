"use client";
import { submitKeepingValues } from "@/lib/form";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { RefreshCw, Send, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { Input, Select, Textarea } from "@/components/ui/field";
import { SidePanel } from "@/components/ui/side-panel";
import type { Option } from "@/components/records/record-form";
import {
  attachInboxItemAction, deleteDraftAction, deleteExternalLinkAction, disconnectMailAction, reprocessInboxItemAction, saveDraftAction, saveMailConnectionAction,
  sendDraftAction, setInboxStatusAction, syncMailAction, uploadInboxAction,
} from "@/lib/actions/inbox";
import type { ActionState } from "@/lib/actions/result";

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
const lbl = "block space-y-1 text-sm";

/* ------------------------------------------------------------------ Capture */
export function CaptureForm({ defaultOpen }: { defaultOpen?: boolean }) {
  const t = useTranslations();
  const router = useRouter();
  const [open, setOpen] = useState(!!defaultOpen);
  const { pending, state, run } = useRun();
  const form = useRef<HTMLFormElement>(null);
  return (
    <>
      <Button onClick={() => setOpen(true)}><Upload className="h-4 w-4" aria-hidden />{t("inbox.capture.button")}</Button>
      {state?.ok && state.data && <span role="status" className="text-xs text-muted">{t("inbox.capture.result", { created: Number(state.data.created), duplicates: Number(state.data.duplicates), skipped: Number(state.data.skipped) })}</span>}
      <SidePanel open={open} onClose={() => setOpen(false)} title={t("inbox.capture.button")}>
        <form ref={form} className="space-y-3 text-sm" onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          run(() => uploadInboxAction(fd), (r) => {
            form.current?.reset(); setOpen(false);
            if (r?.data?.lastId && Number(r.data.created) + Number(r.data.duplicates) === 1) router.push(`/inbox/${r.data.lastId}`);
          });
        }}>
          <label className={lbl}><span className="font-medium">{t("inbox.capture.files")}</span>
            <Input type="file" name="files" multiple accept=".pdf,.xlsx,.docx,.csv,.txt,.eml,.jpg,.jpeg,.png,.webp" /></label>
          <p className="text-xs text-muted">{t("inbox.capture.filesHint")}</p>
          <label className={lbl}><span className="font-medium">{t("inbox.capture.text")}</span>
            <Textarea name="text" rows={5} maxLength={200000} /></label>
          {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
          <Button type="submit" disabled={pending}>{pending ? t("common.loading") : t("inbox.capture.submit")}</Button>
        </form>
      </SidePanel>
    </>
  );
}

/* ------------------------------------------------------------------ Connexion */
export function SyncMailButton({ disabled }: { disabled?: boolean }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button size="sm" variant="outline" disabled={pending || disabled} onClick={() => run(() => syncMailAction())}>
        <RefreshCw className="h-4 w-4" aria-hidden />{pending ? t("inbox.mail.syncing") : t("inbox.mail.sync")}</Button>
      {state?.ok && state.data && <span role="status" className="text-xs text-muted">{t("inbox.mail.syncResult", {
        fetched: Number(state.data.fetched), created: Number(state.data.created), duplicates: Number(state.data.duplicates), skipped: Number(state.data.skipped) })}
        {state.data.more === "true" ? ` ${t("inbox.mail.more")}` : ""}</span>}
      {state?.error && <span role="alert" className="text-xs text-danger">{t(state.error)}</span>}
    </span>
  );
}

export function MailConnectionForm({ initial, hasSecret }: { initial: Record<string, unknown>; hasSecret: boolean }) {
  const t = useTranslations();
  const [state, action, pending] = useActionState(saveMailConnectionAction, undefined);
  const v = (k: string) => (initial[k] == null ? "" : String(initial[k]));
  const fe = state?.fieldErrors ?? {};
  const field = (name: string, type = "text", extra: Record<string, unknown> = {}) => (
    <label className={lbl}><span className="font-medium">{t(`inbox.mail.f.${name}`)}</span>
      <Input name={name} type={type} defaultValue={v(name)} aria-invalid={!!fe[name]} {...extra} />
      {fe[name] && <span className="text-xs text-danger">{t("errors.validation")}</span>}</label>
  );
  return (
    <form onSubmit={submitKeepingValues(action)} className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {field("from_address", "email", { required: true, autoComplete: "email" })}
        {field("username", "text", { required: true, autoComplete: "username" })}
        <label className={`${lbl} sm:col-span-2`}><span className="font-medium">{t("inbox.mail.f.password")}</span>
          <Input name="password" type="password" autoComplete="current-password" placeholder={hasSecret ? t("inbox.mail.passwordKept") : ""} required={!hasSecret} />
          <span className="text-xs text-muted">{t("inbox.mail.passwordHint")}</span></label>
        {field("from_name")}
        {field("folder", "text", { required: true })}
        {field("imap_host", "text", { required: true })}
        {field("imap_port", "number", { required: true, min: 1, max: 65535 })}
        {field("smtp_host", "text", { required: true })}
        {field("smtp_port", "number", { required: true, min: 1, max: 65535 })}
        <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" name="imap_tls" value="true" defaultChecked={initial.imap_tls !== false} />{t("inbox.mail.f.imap_tls")}</label>
        <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" name="smtp_tls" value="true" defaultChecked={initial.smtp_tls !== false} />{t("inbox.mail.f.smtp_tls")}</label>
        {field("since_days", "number", { required: true, min: 1, max: 90 })}
        <label className={lbl}><span className="font-medium">{t("inbox.mail.f.filter")}</span>
          <Select name="filter" defaultValue={v("filter") || "contacts"}>
            <option value="contacts">{t("inbox.mail.filter.contacts")}</option><option value="all">{t("inbox.mail.filter.all")}</option></Select></label>
      </div>
      <p className="text-xs text-muted">{t("inbox.mail.tlsHint")}</p>
      {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
      {state?.ok && <Alert tone="ok">{t("inbox.mail.tested", { n: Number(state.data?.messages ?? 0) })}</Alert>}
      <Button type="submit" disabled={pending}>{pending ? t("inbox.mail.testing") : t("inbox.mail.save")}</Button>
    </form>
  );
}

export function DisconnectMailButton({ id }: { id: string }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex items-center gap-2">
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => { if (confirm(t("inbox.mail.confirmDisconnect"))) run(() => disconnectMailAction(id)); }}>{t("inbox.mail.disconnect")}</Button>
      {state?.error && <span role="alert" className="text-xs text-danger">{t(state.error)}</span>}
    </span>
  );
}

/* ------------------------------------------------------------------ Traitement d'un élément */
export function AttachForm({ itemId, options, defaults, reassign }: {
  itemId: string; reassign: boolean;
  options: { projects: Option[]; organizations: Option[]; contacts: Option[]; equipment: Option[] };
  defaults: { project_id?: string; organization_id?: string | null; contact_id?: string | null; equipment_id?: string | null };
}) {
  const t = useTranslations();
  const router = useRouter();
  const [state, action, pending] = useActionState(attachInboxItemAction.bind(null, itemId), undefined);
  useEffect(() => { if (state?.ok) router.refresh(); }, [state, router]);
  const sel = (name: string, opts: Option[], def?: string | null, required = false) => (
    <label className={lbl}><span className="font-medium">{t(`fields.${name}`)}{required ? " *" : ""}</span>
      <Select id={`attach-${name}`} name={name} defaultValue={def ?? ""} required={required}>
        <option value="">—</option>{opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select></label>
  );
  return (
    <form onSubmit={submitKeepingValues(action)} className="space-y-3">
      {sel("project_id", options.projects, defaults.project_id, true)}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {sel("organization_id", options.organizations, defaults.organization_id)}
        {sel("contact_id", options.contacts, defaults.contact_id)}
        {sel("equipment_id", options.equipment, defaults.equipment_id)}
      </div>
      {!reassign && <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" name="journal" value="on" defaultChecked />{t("inbox.item.journal")}</label>}
      {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
      <Button type="submit" variant="accent" disabled={pending}>{reassign ? t("inbox.item.reassign") : t("inbox.item.attach")}</Button>
    </form>
  );
}

export function ItemButtons({ id, status }: { id: string; status: string }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => reprocessInboxItemAction(id))}>{t("inbox.item.reprocess")}</Button>
      {status === "a_traiter" && <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => setInboxStatusAction(id, "ignore"))}>{t("inbox.item.ignore")}</Button>}
      {status === "ignore" && <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => setInboxStatusAction(id, "a_traiter"))}>{t("inbox.item.restore")}</Button>}
      {state?.ok && <span role="status" className="text-xs text-muted">{t("common.saved")}</span>}
      {state?.error && <span role="alert" className="text-xs text-danger">{t(state.error)}</span>}
    </span>
  );
}

/* ------------------------------------------------------------------ Brouillons */
export interface DraftInit { id?: string; to?: string; cc?: string; subject?: string; body?: string; project_id?: string | null; inbox_item_id?: string | null; in_reply_to?: string | null }

export function DraftButton({ label, init, projects, variant = "outline" }: { label: string; init: DraftInit; projects: Option[]; variant?: "outline" | "ghost" | "accent" }) {
  const t = useTranslations();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await saveDraftAction(init.id ?? null, prev, fd);
    if (r?.ok) { setOpen(false); router.refresh(); }
    return r;
  }, undefined);
  return (
    <>
      <Button size="sm" variant={variant} onClick={() => setOpen(true)}>{label}</Button>
      <SidePanel open={open} onClose={() => setOpen(false)} title={label}>
        <form onSubmit={submitKeepingValues(action)} className="space-y-3 text-sm">
          <input type="hidden" name="inbox_item_id" value={init.inbox_item_id ?? ""} />
          <input type="hidden" name="in_reply_to" value={init.in_reply_to ?? ""} />
          <label className={lbl}><span className="font-medium">{t("inbox.draft.to")} *</span><Input id="draft-to" name="to" defaultValue={init.to ?? ""} required /></label>
          <label className={lbl}><span className="font-medium">{t("inbox.draft.cc")}</span><Input name="cc" defaultValue={init.cc ?? ""} /></label>
          <label className={lbl}><span className="font-medium">{t("inbox.draft.subject")} *</span><Input id="draft-subject" name="subject" defaultValue={init.subject ?? ""} required maxLength={500} /></label>
          <label className={lbl}><span className="font-medium">{t("fields.project_id")}</span>
            <Select name="project_id" defaultValue={init.project_id ?? ""}><option value="">—</option>{projects.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select></label>
          <label className={lbl}><span className="font-medium">{t("inbox.draft.body")} *</span><Textarea id="draft-body" name="body" rows={10} defaultValue={init.body ?? ""} required maxLength={50000} /></label>
          {state?.error && <Alert tone="danger">{t(state.error)}{state.fieldErrors?.to && state.fieldErrors.to !== "required" ? ` : ${state.fieldErrors.to}` : ""}</Alert>}
          <p className="text-xs text-muted">{t("inbox.draft.notSentHint")}</p>
          <Button type="submit" disabled={pending}>{t("inbox.draft.save")}</Button>
        </form>
      </SidePanel>
    </>
  );
}

export function SendDraftButtons({ id, to, canSend }: { id: string; to: string; canSend: boolean }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button size="sm" variant="accent" disabled={pending || !canSend} title={canSend ? undefined : t("inbox.draft.needConnection")}
        onClick={() => { if (confirm(t("inbox.draft.confirmSend", { to }))) run(() => sendDraftAction(id)); }}>
        <Send className="h-4 w-4" aria-hidden />{pending ? t("inbox.draft.sending") : t("inbox.draft.send")}</Button>
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => { if (confirm(t("inbox.draft.confirmDelete"))) run(() => deleteDraftAction(id)); }}>{t("common.delete")}</Button>
      {state?.error && <span role="alert" className="text-xs text-danger">{t(state.error)}</span>}
    </span>
  );
}

export function DeleteLinkButton({ id }: { id: string }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex items-center gap-1">
      <Button size="sm" variant="ghost" disabled={pending} aria-label={t("common.delete")} onClick={() => { if (confirm(t("inbox.links.confirmDelete"))) run(() => deleteExternalLinkAction(id)); }}>{t("common.delete")}</Button>
      {state?.error && <span role="alert" className="text-xs text-danger">{t(state.error)}</span>}
    </span>
  );
}
