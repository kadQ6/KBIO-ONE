import Link from "next/link";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ExtractButton } from "@/components/ai/ai-client";
import { AttachForm, DraftButton, ItemButtons } from "@/components/inbox/inbox-client";
import { StatusBadge } from "@/components/status-badges";
import { Alert, Badge, Card, PageHeader } from "@/components/ui/feedback";
import { aiStatus } from "@/lib/ai/client";
import type { Extraction } from "@/lib/ai/features";
import { requirePage } from "@/lib/auth/guards";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { classifyInbox, emailOf, replySubject, INBOX_OUTCOMES, INBOX_NEW, type InboxOutcome, type Suggestion } from "@/lib/domain/inbox";
import { OutcomeForm } from "@/components/inbox/outcome-form";
import { can } from "@/lib/auth/permissions";
import { loadOptions } from "@/lib/queries/options";
import { titled } from "@/i18n/metadata";
import { OrgLink } from "@/components/ui/org-link";
import { requestTimeZone, serverToday } from "@/lib/time/server";
import { ItemDashboard } from "./item-dashboard";

export const generateMetadata = titled("inbox");
export const dynamic = "force-dynamic";

export default async function InboxItemPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePage("inbox.use");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const t = await getTranslations();
  const fmt = await getFormatter();
  const dt = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium", timeStyle: "short" }) : "—");

  const data = await dbAsCurrentUser(async (tx, u) => {
    const [it] = await tx`SELECT i.*, p.code AS project_code, p.title AS project_title, o.name AS org_name, e.code AS eq_code,
        concat_ws(' ', c.first_name, c.last_name) AS contact_name, pu.full_name AS processed_name
      FROM inbox_items i LEFT JOIN projects p ON p.id = i.project_id LEFT JOIN organizations o ON o.id = i.organization_id
      LEFT JOIN contacts c ON c.id = i.contact_id LEFT JOIN equipment e ON e.id = i.equipment_id LEFT JOIN users pu ON pu.id = i.processed_by
      WHERE i.id = ${id}`;
    if (!it) return null;
    const mine = it.owner_id === u.userId;
    const atts = await tx`SELECT a.document_id, a.filename, a.is_original, d.mime_type, d.size_bytes, d.sha256 FROM inbox_attachments a
      JOIN documents d ON d.id = a.document_id WHERE a.inbox_item_id = ${id} ORDER BY a.is_original DESC, a.filename`;
    const s = it.suggestion as Suggestion & { ignored_attachments?: string[]; in_reply_to?: string; message_id?: string };
    const sugIds = (s.projects ?? []).map((p) => p.id);
    const sugProjects = sugIds.length ? await tx`SELECT id, code, title FROM projects WHERE id = ANY(${sugIds})` : [];
    const options = mine ? {
      projects: (await tx`SELECT id AS value, code || ' — ' || title AS label FROM projects
        WHERE archived_at IS NULL AND status NOT IN ('cloture_final','annule') AND app.project_write_ok(tenant_id, id) ORDER BY code LIMIT 1000`).map((r) => ({ value: String(r.value), label: String(r.label) })),
      ...(await loadOptions(tx, ["organizations", "contacts", "equipment"])),
    } : null;
    // Issues (2026-12-11) : type de l'expéditeur pour la classification, options des formulaires de création
    const senderOrgId = (s.organization_id as string | null) ?? (it.organization_id as string | null);
    const [senderOrg] = senderOrgId ? await tx`SELECT kinds FROM organizations WHERE id = ${senderOrgId}` : [];
    // Traitements déjà faits (0044 : plusieurs par élément, un par type)
    const outcomes = await tx`SELECT o.outcome, o.created_kind, o.created_id, o.project_id, sq.opportunity_id AS created_opp FROM inbox_outcomes o
      LEFT JOIN supplier_quotes sq ON o.created_kind = 'supplier_quote' AND sq.id = o.created_id
      WHERE o.inbox_item_id = ${id} ORDER BY o.created_at, o.id`;
    const outcomeOptions = mine ? {
      ...(await loadOptions(tx, ["entities", "organizations", "suppliers", "opportunities"])),
      // Projets visibles (RLS) : la création reste contrôlée par la RLS du module (finances, actions, journal)
      projects: (await tx`SELECT id AS value, code || ' — ' || title AS label FROM projects WHERE archived_at IS NULL AND status NOT IN ('cloture_final','annule')
        ORDER BY code LIMIT 1000`).map((r) => ({ value: String(r.value), label: String(r.label) })),
    } : null;
    const drafts = mine ? await tx`SELECT id, subject, status, sent_at FROM email_drafts WHERE inbox_item_id = ${id} ORDER BY created_at DESC` : [];
    return { it, mine, atts, s, sugProjects, options, drafts, senderKinds: (senderOrg?.kinds as string[] | undefined) ?? [], outcomeOptions, outcomes, ai: mine ? (await aiStatus(tx)).ok : false };
  });
  if (!data) notFound();
  const { it, mine, atts, s, sugProjects, options, ai } = data;
  const ex = it.ai_extraction as Extraction | null;
  const top = s.projects?.[0]?.id;
  const topCode = sugProjects.find((x) => x.id === top)?.code as string | undefined ?? null;
  const reasonText = (r: { kind: string; value: string }) => t(`inbox.reason.${r.kind}`, { value: r.value });
  // Classification déterministe (proposition) + extraction ; l'extraction IA, si présente et validée par l'utilisateur, n'est pas utilisée ici
  const cls = classifyInbox({ subject: it.subject as string | null, body: it.body_text as string | null, sender: it.sender as string | null,
    filenames: atts.map((a) => String(a.filename)), mimeTypes: atts.map((a) => String(a.mime_type)), senderKinds: data.senderKinds });
  const today = await serverToday();
  const done = new Set(data.outcomes.map((o) => String(o.outcome)));
  // Audit 2026-12 : le même type peut être traité plusieurs fois (deux factures dans un message) ; dédoublonnage par envoi
  const allowed = INBOX_OUTCOMES.filter((o) => can(user.role, o === "prospect" || o === "devis_fournisseur" ? "business.edit" : o === "facture" || o === "depense" ? "finance.edit" : "inbox.attach")) as InboxOutcome[];
  const ccy = cls.extracted.currency ?? "EUR";
  const subj = String(it.subject ?? "").slice(0, 300);
  const outcomeDefaults: Record<string, string | null> = {
    title: subj || null, label: subj ? subj.slice(0, 500) : null, currency: ccy, estimated_amount: cls.extracted.amount,
    client_org_id: s.organization_id ?? null, supplier_org_id: s.organization_id ?? null, org_id: s.organization_id ?? null,
    project_id: top && data.outcomeOptions?.projects.some((p) => p.value === top) ? top : null, equipment_id: s.equipment_ids?.[0] ?? null,
    number: cls.extracted.number, quote_ref: cls.extracted.number, issue_date: cls.extracted.date ?? today, quote_date: cls.extracted.date, spent_on: cls.extracted.date ?? today,
    amount_ht: cls.extracted.amount && cls.extracted.taxAmount ? String((Number(cls.extracted.amount) - Number(cls.extracted.taxAmount)).toFixed(2)) : cls.extracted.amount,
    amount_ttc: cls.extracted.amount, tax_amount: cls.extracted.taxAmount, category: /taxi|uber|train|vol|billet|péage|parking|carburant/i.test(subj) ? "transport" : /hôtel|hotel/i.test(subj) ? "hebergement" : /restaurant|repas/i.test(subj) ? "repas" : "autre",
  };
  // 2026-12-19 : extraction IA (si lancée) ⇒ émetteur, référence, date et devise du document repris dans le formulaire ; un émetteur
  // inconnu est proposé en « + Nouveau fournisseur » au lieu de laisser la liste vide. Proposition à vérifier avant « Créer ».
  outcomeDefaults.legal_entity_id = data.outcomeOptions?.entities?.[0]?.value ?? null;
  if (ex) {
    const norm = (x: string) => x.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
    const issuer = ex.emetteur?.trim() || null;
    if (issuer && !outcomeDefaults.supplier_org_id) {
      const n = norm(issuer);
      const hit = (data.outcomeOptions?.suppliers ?? []).find((o) => { const m = norm(o.label); return m && (m === n || m.includes(n) || n.includes(m)); });
      outcomeDefaults.supplier_org_id = outcomeDefaults.org_id = hit?.value ?? INBOX_NEW;
      outcomeDefaults.new_supplier_name = hit ? null : issuer.slice(0, 300);
    }
    if (ex.reference) outcomeDefaults.quote_ref = outcomeDefaults.number = ex.reference.slice(0, 100);
    if (ex.date_document && /^\d{4}-\d{2}-\d{2}$/.test(ex.date_document)) outcomeDefaults.quote_date = outcomeDefaults.issue_date = ex.date_document;
    const dev = ex.montants.find((m) => m.devise && /^[A-Z]{3}$/.test(m.devise))?.devise;
    if (dev && !cls.extracted.currency) outcomeDefaults.currency = dev;
  }
  if (!outcomeDefaults.new_opportunity_title) outcomeDefaults.new_opportunity_title = subj || null;

  return (
    <>
      <Breadcrumbs items={[{ label: t("nav.inbox"), href: "/inbox" }, { label: String(it.subject || t("inbox.item.noSubject")) }]} />
      <PageHeader title={String(it.subject || t("inbox.item.noSubject"))}
        description={<span className="inline-flex flex-wrap items-center gap-2"><Badge>{t(`enums.inboxSource.${it.source}`)}</Badge><StatusBadge kind="inboxStatus" value={String(it.status)} />
          <span>{t("inbox.item.receivedOn", { date: dt(it.received_at) })}</span></span>}
        actions={mine ? <ItemButtons id={id} status={String(it.status)} /> : undefined} />
      <ItemDashboard it={it} atts={atts} ignored={s.ignored_attachments ?? []} topCode={topCode}
        confidence={s.confidence ?? "aucune"} drafts={data.drafts} mine={mine} ai={ai} extracted={!!ex} today={await serverToday()} timeZone={await requestTimeZone()} />
      <div className="grid gap-4 xl:grid-cols-5">
        <div className="space-y-4 xl:col-span-3">
          <Card className="space-y-2 text-sm">
            <h2 className="font-semibold">{t("inbox.item.original")}</h2>
            {it.sender && <p><span className="text-muted">{t("inbox.item.from")} :</span> {String(it.sender)}</p>}
            {it.recipients && <p><span className="text-muted">{t("inbox.item.to")} :</span> {String(it.recipients)}</p>}
            {it.external_id && <p className="break-all text-xs text-muted">Message-ID : {String(it.external_id)}</p>}
            <p className="text-xs text-muted">SHA-256 : <span className="font-mono">{String(it.content_hash)}</span></p>
            <Alert tone="info">{t("inbox.item.untrusted")}</Alert>
            {it.body_text ? <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap break-words rounded border border-border bg-surface-2 p-3 font-sans text-sm">{String(it.body_text)}</pre> : null}
          </Card>
          <Card id="pieces" className="scroll-mt-20 space-y-2 text-sm">
            <h2 className="font-semibold">{t("inbox.item.attachments")} ({atts.length})</h2>
            <ul className="space-y-1">{atts.map((a) => (
              <li key={String(a.document_id)} className="flex flex-wrap items-center gap-2">
                <a href={`/documents/${a.document_id}`} className="text-accent hover:underline">{String(a.filename)}</a>
                {a.is_original ? <Badge tone="accent">{t("inbox.item.originalBadge")}</Badge> : null}
                <span className="text-xs text-muted">{fmt.number(Number(a.size_bytes) / 1024, { maximumFractionDigits: 0 })} Ko</span>
              </li>))}</ul>
            {(s.ignored_attachments?.length ?? 0) > 0 && <p className="text-xs text-warn">{t("inbox.item.ignoredAtt", { files: s.ignored_attachments!.join(", ") })}</p>}
          </Card>
        </div>
        <div className="space-y-4 xl:col-span-2">
          {mine && it.status !== "ignore" && (
            <Card id="issue" className="scroll-mt-20 space-y-2 text-sm">
              <h2 className="flex flex-wrap items-center gap-2 font-semibold">{t("inbox.outcome.title")}
                {done.size === 0 && <><Badge tone="accent">{t(`inbox.outcome.k.${cls.outcome}`)}</Badge><StatusBadge kind="confidence" value={cls.confidence} /></>}</h2>
              {done.size > 0 && (
                <ul className="space-y-1" aria-label={t("inbox.outcome.doneList")}>
                  {data.outcomes.map((o) => (
                    <li key={String(o.created_id)} data-outcome={String(o.outcome)}>{t(`inbox.outcome.done.${o.outcome}`)}{" "}
                      <Link href={createdHref(o)} className="text-accent hover:underline">{t("inbox.outcome.open")}</Link></li>))}
                </ul>)}
              {allowed.length > 0 && data.outcomeOptions && <>
                {done.size > 0 && <p className="pt-1 text-xs text-muted">{t("inbox.outcome.another")}</p>}
                <p className="text-xs text-muted">{t("inbox.outcome.extracted", {
                  amount: cls.extracted.amount ? `${cls.extracted.amount} ${cls.extracted.currency ?? ""}`.trim() : "—", date: cls.extracted.date ?? "—", number: cls.extracted.number ?? "—" })}</p>
                <OutcomeForm key={data.outcomes.length} itemId={id} proposed={done.has(cls.outcome) || !allowed.includes(cls.outcome) ? allowed[0]! : cls.outcome} allowed={allowed} defaults={outcomeDefaults}
                  options={{ projects: data.outcomeOptions.projects, organizations: data.outcomeOptions.organizations ?? [], suppliers: data.outcomeOptions.suppliers ?? [],
                    entities: data.outcomeOptions.entities ?? [], opportunities: data.outcomeOptions.opportunities ?? [], equipment: options?.equipment ?? [] }} />
              </>}
            </Card>
          )}
          {it.status === "rattache" && (
            <Card className="space-y-1 text-sm">
              <h2 className="font-semibold">{t("inbox.item.attachedTitle")}</h2>
              <p><Link href={`/projects/${it.project_id}?tab=documents`} className="text-accent hover:underline">{String(it.project_code)} — {String(it.project_title)}</Link></p>
              {it.org_name && <p className="text-muted"><OrgLink id={it.organization_id} name={it.org_name} /></p>}
              {it.contact_name && <p className="text-muted">{String(it.contact_name)}</p>}
              {it.eq_code && <p><Link href={`/biomedical/equipment/${it.equipment_id}`} className="font-mono text-xs hover:underline">{String(it.eq_code)}</Link></p>}
              {it.activity_id && <p><Link href={`/projects/${it.project_id}?tab=journal`} className="text-xs text-accent hover:underline">{t("inbox.item.journalEntry")}</Link></p>}
              <p className="text-xs text-muted">{t("inbox.item.processedBy", { name: String(it.processed_name ?? "—"), date: dt(it.processed_at) })}</p>
            </Card>
          )}
          <Card id="suggestion" className="scroll-mt-20 space-y-2 text-sm">
            <h2 className="flex items-center gap-2 font-semibold">{t("inbox.item.suggestion")} <StatusBadge kind="confidence" value={s.confidence ?? "aucune"} /></h2>
            {(s.projects ?? []).length === 0 ? <p className="text-muted">{t("inbox.item.noSuggestion")}</p> : (
              <ul className="space-y-1">{s.projects.map((p) => {
                const pr = sugProjects.find((x) => x.id === p.id);
                return <li key={p.id}><span className="font-mono text-xs">{pr ? String(pr.code) : "?"}</span> {pr ? String(pr.title) : ""}
                  <span className="block text-xs text-muted">{p.reasons.map(reasonText).join(" · ")}</span></li>;
              })}</ul>
            )}
            <p className="text-xs text-muted">{t("inbox.item.suggestionHint")}</p>
          </Card>
          {mine && (ai || ex) && (
            <Card id="extraction" className="scroll-mt-20 space-y-2 text-sm">
              <h2 className="flex flex-wrap items-center gap-2 font-semibold">{t("inbox.ai.title")} {ex ? <Badge tone="info">{t("inbox.ai.unvalidated")}</Badge> : null}</h2>
              {ex ? (
                <>
                  <dl className="grid grid-cols-3 gap-x-2 gap-y-1">
                    <dt className="text-muted">{t("inbox.ai.type")}</dt><dd className="col-span-2">{t(`inbox.ai.docType.${ex.type_document}`)}</dd>
                    <dt className="text-muted">{t("inbox.ai.date")}</dt><dd className="col-span-2">{ex.date_document ?? "—"}</dd>
                    <dt className="text-muted">{t("inbox.ai.reference")}</dt><dd className="col-span-2">{ex.reference ?? "—"}</dd>
                    <dt className="text-muted">{t("inbox.ai.issuer")}</dt><dd className="col-span-2">{ex.emetteur ?? "—"}</dd>
                    <dt className="text-muted">{t("inbox.ai.codes")}</dt><dd className="col-span-2">{ex.codes_projet.length ? ex.codes_projet.map((c) => (
                      <span key={c} className="mr-1 font-mono text-xs">{c}{ex.codes_connus.includes(c) ? <Badge tone="ok">{t("inbox.ai.known")}</Badge> : <Badge tone="warn">{t("inbox.ai.unknown")}</Badge>}</span>)) : "—"}</dd>
                  </dl>
                  {ex.montants.length > 0 && <table className="w-full text-xs"><tbody>{ex.montants.map((m, i) => (
                    <tr key={i}><td className="py-0.5">{m.libelle}</td><td className="text-right font-mono">{m.montant} {m.devise ?? ""}</td></tr>))}</tbody></table>}
                  {ex.montants_invalides > 0 && <p className="text-xs text-warn">{t("inbox.ai.badAmounts", { n: ex.montants_invalides })}</p>}
                  {ex.equipements.length > 0 && <ul className="text-xs">{ex.equipements.map((e, i) => <li key={i}>{[e.fabricant, e.modele, e.numero_serie && `n° ${e.numero_serie}`].filter(Boolean).join(" · ")}</li>)}</ul>}
                  <p className="text-xs">{ex.resume}</p>
                  {ex.elements_incertains.length > 0 && <p className="text-xs text-warn">{t("inbox.ai.uncertain")} : {ex.elements_incertains.join(" ; ")}</p>}
                  <p className="text-xs text-muted">{t("inbox.ai.hint", { file: ex.fichier })}</p>
                </>
              ) : <p className="text-xs text-muted">{t("inbox.ai.intro")}</p>}
              {ai && <ExtractButton id={id} again={!!ex} />}
            </Card>
          )}
          {mine && options && it.status !== "ignore" && (
            <Card id="rattacher" className="scroll-mt-20 space-y-2 text-sm">
              <h2 className="font-semibold">{it.status === "rattache" ? t("inbox.item.reassign") : t("inbox.item.attachTitle")}</h2>
              <AttachForm itemId={id} reassign={it.status === "rattache"} options={{ projects: options.projects, organizations: options.organizations ?? [], contacts: options.contacts ?? [], equipment: options.equipment ?? [] }}
                defaults={it.status === "rattache"
                  ? { project_id: String(it.project_id), organization_id: it.organization_id as string, contact_id: it.contact_id as string, equipment_id: it.equipment_id as string }
                  : { project_id: options.projects.some((p) => p.value === top) ? top : "", organization_id: s.organization_id, contact_id: s.contact_id, equipment_id: s.equipment_ids?.[0] ?? null }} />
            </Card>
          )}
          {mine && it.source === "email" && (
            <Card id="reponse" className="scroll-mt-20 space-y-2 text-sm">
              <h2 className="font-semibold">{t("inbox.draft.title")}</h2>
              <DraftButton label={t("inbox.draft.reply")} projects={options?.projects ?? []}
                init={{ to: emailOf(String(it.sender ?? "")) ?? "", subject: replySubject(String(it.subject ?? "")), project_id: (it.project_id as string) ?? (top ?? null),
                  inbox_item_id: id, in_reply_to: s.message_id ?? null, body: "" }} />
              <ul className="space-y-1">{data.drafts.map((d) => <li key={String(d.id)} className="flex items-center gap-2">
                <Link href="/inbox?view=brouillons" className="hover:underline">{String(d.subject)}</Link><StatusBadge kind="draftStatus" value={String(d.status)} /></li>)}</ul>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

/** Lien vers une fiche créée depuis l'élément (traitement validé). */
function createdHref(it: Record<string, unknown>): string {
  const id = String(it.created_id);
  switch (it.created_kind) {
    case "opportunity": return `/business/opportunities/${id}`;
    case "invoice": return `/finance/invoices/${id}`;
    case "expense": return `/finance/expenses/${id}`;
    case "action": return `/projects/${it.project_id}?tab=actions`;
    case "activity": return `/projects/${it.project_id}?tab=journal`;
    case "supplier_quote": return it.created_opp ? `/business/opportunities/${it.created_opp}?tab=devis` : "/business";
    default: return "/business";
  }
}
