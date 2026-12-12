import { FavoriteButton } from "@/components/favorites/favorites-client";
import { isFavorite } from "@/lib/queries/favorites";
import Link from "next/link";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { ViewTabs } from "@/components/ui/view-tabs";
import { OrgLink } from "@/components/ui/org-link";
import { notFound } from "next/navigation";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { DataTable } from "@/components/list/data-table";
import { CreateRecordButton, EditRecordTrigger } from "@/components/records/record-panel";
import { StatusBadge } from "@/components/status-badges";
import { Alert, Badge, Card, EmptyState } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { DataMenu } from "@/components/data-io/data-menu";
import { dbAsCurrentUser } from "@/lib/auth/session";
import type { OpportunityStage } from "@/lib/domain/business";
import { negotiationDraft } from "@/lib/domain/comparison";
import { lineCosting, lineSale, proposalTotals } from "@/lib/domain/costing";
import { compare, comparisonPicks, loadComparisonData } from "@/lib/queries/business";
import { loadOptions } from "@/lib/queries/options";
import { cn } from "@/lib/utils";
import {
  AutoMatchButton, ConvertButton, CopyDraft, MatchControls, NewVersionButtons, QuoteImport, RowDelete, StageChanger, SupplierSteps, ValidateVersionButton,
} from "./opportunity-client";
import { loadOpportunityDashboard, OpportunityDashboard } from "./opportunity-dashboard";
import { serverToday } from "@/lib/time/server";
import { ApplyComparisonButton, SelectQuoteButton, ComplianceStatusSelect, ConsultationPanel, GenerateComplianceButton, OrderFromQuoteButton } from "@/components/business/tender-client";
import { COMPLIANCE_CATEGORIES, complianceLink, complianceSummary, followUp, type ComparisonPick, type ComplianceItem, type ComplianceStatus } from "@/lib/domain/tender";

const TABS = ["synthese", "besoins", "conformite", "consultation", "devis", "comparatif", "offre"] as const;
type Tab = (typeof TABS)[number];
type R = Record<string, unknown>;
const btn = "inline-flex h-8 items-center rounded-md border border-border bg-surface px-3 text-sm hover:bg-surface-2";

export default async function OpportunityPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; ccy?: string; v?: string }> }) {
  const user = await requirePage("business.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const sp = await searchParams;
  const t = await getTranslations();
  const fmt = await getFormatter();
  const locale = (await getLocale()) === "en" ? "en" : "fr";
  const tab: Tab = (TABS as readonly string[]).includes(sp.tab ?? "") ? (sp.tab as Tab) : "synthese";
  const canEdit = can(user.role, "business.edit");
  const d = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium" }) : "—");
  const num = (v: unknown, max = 4) => fmt.number(Number(v), { maximumFractionDigits: max });
  const money = (v: unknown, ccy: string) => fmt.number(Number(v), { style: "currency", currency: ccy });

  const today = await serverToday();
  const data = await dbAsCurrentUser(async (tx) => {
    const [opp] = await tx`
      SELECT o.*, o.stage::text AS stage, c.name AS client_name, le.code AS entity_code, le.name AS entity_name, u.full_name AS owner_name, p.code AS project_code
      FROM opportunities o JOIN legal_entities le ON le.id = o.legal_entity_id
      LEFT JOIN organizations c ON c.id = o.client_org_id LEFT JOIN users u ON u.id = o.owner_id LEFT JOIN projects p ON p.id = o.project_id
      WHERE o.id = ${id}`;
    if (!opp) return null;
    const options = await loadOptions(tx, canEdit ? ["entities", "organizations", "users", "suppliers", "contacts", "rfqs"] : [], { opportunityId: id });
    const q: Record<string, R[]> = {};
    let cmp: ReturnType<typeof compare> | null = null;
    let cmpData: Awaited<ReturnType<typeof loadComparisonData>> | null = null;
    let picks: Map<string, ComparisonPick> = new Map();
    let dash: Awaited<ReturnType<typeof loadOpportunityDashboard>> | null = null;
    if (tab === "synthese") {
      q.history = await tx`SELECT h.*, h.from_stage::text AS from_s, h.to_stage::text AS to_s, u.full_name AS author FROM opportunity_stage_history h
        LEFT JOIN users u ON u.id = h.changed_by WHERE opportunity_id = ${id} ORDER BY id DESC LIMIT 20`;
      q.tenders = await tx`SELECT id, title, reference, deadline, source_url FROM tenders WHERE opportunity_id = ${id}`;
      dash = await loadOpportunityDashboard(tx, id);
    } else if (tab === "besoins") {
      q.reqs = await tx`SELECT * FROM requirements WHERE opportunity_id = ${id} ORDER BY lot, line_no`;
    } else if (tab === "conformite") {
      q.compliance = await tx`SELECT c.*, u.full_name AS owner_name FROM tender_compliance c LEFT JOIN users u ON u.id = c.owner_id
        WHERE c.opportunity_id = ${id} ORDER BY c.category, c.line_no`;
      // Lien comparatif ↔ matrice : offre retenue par besoin (moins-disant validé)
      picks = comparisonPicks(await loadComparisonData(tx, id), String(opp.currency), today);
      q.meta = await tx`SELECT count(*)::int AS todo FROM requirements r WHERE r.opportunity_id = ${id}
        AND NOT EXISTS (SELECT 1 FROM tender_compliance c WHERE c.requirement_id = r.id)`;
    } else if (tab === "consultation") {
      q.lots = await tx`SELECT DISTINCT lot FROM requirements WHERE opportunity_id = ${id} ORDER BY lot`;
      q.rfqs = await tx`SELECT *, due_date::text AS due_iso FROM rfqs WHERE opportunity_id = ${id} ORDER BY created_at`;
      q.suppliers = await tx`SELECT s.*, s.sent_on::text AS sent_iso, s.last_reminder_on::text AS last_iso, o.name AS supplier_name, concat_ws(' ', c.first_name, c.last_name) AS contact_name FROM rfq_suppliers s JOIN rfqs r ON r.id = s.rfq_id
        JOIN organizations o ON o.id = s.supplier_org_id LEFT JOIN contacts c ON c.id = s.contact_id WHERE r.opportunity_id = ${id} ORDER BY o.name`;
    } else if (tab === "devis" || tab === "comparatif") {
      cmpData = await loadComparisonData(tx, id);
      if (tab === "devis") q.quoteOrders = await tx`SELECT po.id, po.reference, po.source_quote_id FROM purchase_orders po
        JOIN supplier_quotes sq ON sq.id = po.source_quote_id WHERE sq.opportunity_id = ${id} AND po.status <> 'annulee'`;
      if (tab === "comparatif") cmp = compare(cmpData, /^[A-Z]{3}$/.test(sp.ccy ?? "") ? sp.ccy! : String(opp.currency), today);
    } else if (tab === "offre") {
      q.versions = await tx`SELECT v.*, u.full_name AS validator FROM proposal_versions v JOIN proposals p ON p.id = v.proposal_id
        LEFT JOIN users u ON u.id = v.validated_by WHERE p.opportunity_id = ${id} ORDER BY v.version_no DESC`;
      const current = q.versions.find((v) => v.id === sp.v) ?? q.versions[0];
      q.lines = current ? await tx`SELECT * FROM proposal_lines WHERE version_id = ${current.id as string} ORDER BY line_no` : [];
      const [hasBest] = await tx`SELECT EXISTS (SELECT 1 FROM comparison_matches m JOIN requirements r ON r.id = m.requirement_id
        WHERE r.opportunity_id = ${id} AND m.validated) AS ok`;
      q.meta = [{ canBest: !!hasBest?.ok }];
    }
    return { opp, options, q, cmp, cmpData, dash, picks };
  });
  if (!data) notFound();
  const fav = await dbAsCurrentUser((tx) => isFavorite(tx, "opportunity", id));
  const { opp: o, options, q, cmp, cmpData, dash, picks } = data;
  const oppCtx = { opportunity_id: id };
  const editable = canEdit && !o.project_id;

  return (
    <>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Breadcrumbs items={[{ label: t("business.title"), href: "/business" }, { label: t("business.opportunities"), href: "/business?view=pipeline" }, { label: String(o.title) }]} />
          <div className="flex flex-wrap items-center gap-3"><h1 className="mt-1 text-xl font-semibold tracking-tight">{String(o.title)}</h1><FavoriteButton kind="opportunity" id={id} initial={fav} /></div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted">
            <StatusBadge kind="opportunityStage" value={String(o.stage)} />
            {o.client_name ? <span><OrgLink id={o.client_org_id} name={o.client_name} /></span> : null}
            <span>· {String(o.entity_code)}</span>
            {o.country ? <span>· {String(o.country)}</span> : null}
            {o.project_id ? <Link href={`/projects/${o.project_id}`} className="text-accent hover:underline">· {t("business.converted")} {String(o.project_code)}</Link> : null}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <DataMenu canImport={false} canDeposit={can(user.role, "inbox.use")} />
          {editable && <>
            <StageChanger oppId={id} stage={o.stage as OpportunityStage} goDecision={(o.go_decision as string) ?? null} />
            <EditRecordTrigger kind="opportunity" title={t("common.edit")} initial={o as R} options={options} className={btn}>{t("common.edit")}</EditRecordTrigger>
          </>}
        </div>
      </div>

      <ViewTabs label={t("business.tabsLabel")} current={tab}
        tabs={TABS.map((x) => ({ key: x, label: t(`business.tabs.${x}`), href: `/business/opportunities/${id}?tab=${x}` }))} />

      {tab === "synthese" && dash && <OpportunityDashboard id={id} o={o as R} dash={dash} today={today} canEdit={editable} />}
      {tab === "synthese" && (
        <div id="opportunite-fiche" className="grid scroll-mt-20 gap-4 lg:grid-cols-3">
          <div className="space-y-4 lg:col-span-2">
            {o.stage === "gagne" && canEdit && !o.project_id && (
              <Alert tone="info"><p className="mb-2">{t("business.convertHint")}</p><ConvertButton oppId={id} /></Alert>
            )}
            <Card>
              <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                {[
                  [t("projects.client"), o.client_name ? <OrgLink key="c" id={o.client_org_id} name={o.client_name} className="text-accent hover:underline" /> : "—"], [t("projects.entity"), `${o.entity_code} — ${o.entity_name}`],
                  [t("fields.owner_id"), o.owner_name ?? "—"], [t("fields.project_type"), t(`enums.projectType.${o.project_type}`)],
                  [t("fields.estimated_amount"), o.estimated_amount ? money(o.estimated_amount, String(o.currency)) : "—"],
                  [t("fields.probability"), o.probability !== null ? `${o.probability} %` : "—"],
                  [t("fields.deadline"), d(o.deadline)], [t("fields.funding"), o.funding ?? "—"],
                  [t("fields.next_action"), o.next_action ? `${o.next_action} · ${d(o.next_action_date)}` : "—"],
                  [t("fields.go_decision"), o.go_decision ? `${t(`enums.goDecision.${o.go_decision}`)}${o.go_rationale ? ` — ${o.go_rationale}` : ""}` : "—"],
                ].map(([k, v]) => <div key={String(k)}><dt className="text-xs text-muted">{String(k)}</dt><dd>{v !== null && typeof v === "object" ? v : String(v)}</dd></div>)}
              </dl>
              {o.source_url ? <a href={String(o.source_url)} target="_blank" rel="noopener noreferrer" className="mt-3 inline-block text-sm text-accent hover:underline">{t("fields.source_url")} ↗</a> : null}
              {o.close_reason ? <p className="mt-3 text-sm text-danger">{String(o.close_reason)}</p> : null}
              {o.description ? <p className="mt-4 whitespace-pre-wrap border-t border-border pt-3 text-sm">{String(o.description)}</p> : null}
            </Card>
            {(q.tenders ?? []).length > 0 && (
              <Card>
                <h2 className="mb-2 text-sm font-semibold">{t("business.tenders")}</h2>
                <ul className="space-y-1 text-sm">{q.tenders!.map((x) => <li key={String(x.id)}>{String(x.reference ?? "")} {String(x.title)}</li>)}</ul>
              </Card>
            )}
          </div>
          <Card>
            <h2 className="mb-2 text-sm font-semibold">{t("business.stageHistory")}</h2>
            <ol className="space-y-2 text-sm">
              {(q.history ?? []).map((h) => (
                <li key={String(h.id)}>
                  <span className="text-xs text-muted">{fmt.dateTime(new Date(String(h.changed_at)), { dateStyle: "short", timeStyle: "short" })} · {String(h.author ?? "")}</span>
                  <p>{h.from_s ? `${t(`enums.opportunityStage.${h.from_s}`)} → ` : ""}{t(`enums.opportunityStage.${h.to_s}`)}</p>
                  {h.reason ? <p className="text-xs text-muted">{String(h.reason)}</p> : null}
                </li>
              ))}
            </ol>
          </Card>
        </div>
      )}

      {tab === "besoins" && (
        <>
          {editable && <div className="mb-3 flex justify-end">
            <CreateRecordButton kind="requirement" title={t("business.newRequirement")} label={t("business.newRequirement")}
              context={oppCtx} defaults={{ line_no: String((q.reqs ?? []).length + 1) }} />
          </div>}
          {(q.reqs ?? []).length === 0 ? <EmptyState title={t("business.requirementsEmpty")} /> : (
            <DataTable rows={q.reqs!} rowKey={(r) => String(r.id)} columns={[
              { key: "no", header: `${t("fields.lot")} / ${t("fields.line_no")}`, className: "whitespace-nowrap font-mono text-xs", render: (r) => `${r.lot}.${r.line_no}` },
              { key: "ref", header: t("fields.reference"), hideOnMobile: true, className: "font-mono text-xs", render: (r) => String(r.reference ?? "—") },
              { key: "des", header: t("fields.designation"), render: (r) => <>
                {editable ? <EditRecordTrigger kind="requirement" title={String(r.designation)} initial={r} context={oppCtx}>{String(r.designation)}</EditRecordTrigger> : String(r.designation)}
                {r.specs ? <span className="block text-xs text-muted">{String(r.specs)}</span> : null}
              </> },
              { key: "qty", header: t("fields.quantity"), className: "whitespace-nowrap text-right", render: (r) => `${num(r.quantity)} ${r.unit}` },
              { key: "del", header: "", render: (r) => editable ? <RowDelete kind="requirement" id={String(r.id)} /> : null },
            ]} />
          )}
        </>
      )}

      {tab === "conformite" && (() => {
        const items = q.compliance ?? [];
        const todo = Number(q.meta?.[0]?.todo ?? 0);
        const sum = complianceSummary(items.map((c) => ({ category: c.category, status: c.status, eliminatory: !!c.eliminatory, response: c.response }) as ComplianceItem), todo);
        return (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-end gap-2">
              <a href={`/business/opportunities/${id}/export?type=compliance`} className={btn}>{t("business.compliance.export")}</a>
              {editable && <GenerateComplianceButton oppId={id} pending={todo} />}
              {editable && <ApplyComparisonButton oppId={id} n={items.filter((c) => c.category === "technique" && c.status === "a_verifier" && c.requirement_id && picks.get(String(c.requirement_id))?.basis === "retenu").length} />}
              {editable && <CreateRecordButton kind="complianceItem" title={t("business.compliance.new")} label={t("business.compliance.new")} context={oppCtx} options={options}
                defaults={{ line_no: String(items.filter((c) => c.category === "technique").length + 1) }} />}
            </div>
            <div className="grid gap-3 sm:grid-cols-3" id="conformite-synthese">
              {(["administratif", "technique", "global"] as const).map((k) => {
                const st = sum[k];
                return <Card key={k} id={`conformite-${k}`}>
                  <p className="text-xs text-muted">{k === "global" ? t("business.compliance.global") : t(`enums.complianceCategory.${k}`)}</p>
                  <p className="text-2xl font-semibold tabular-nums">{st.rate === null ? "—" : `${fmt.number(st.rate)} %`}</p>
                  <p className="text-xs text-muted">{t("business.compliance.counts", { ok: st.counts.conforme, partial: st.counts.partiel, ko: st.counts.non_conforme, todo: st.counts.a_verifier, na: st.counts.sans_objet })}</p>
                  {st.eliminatoryKo > 0 && <p className="mt-1 text-sm text-danger">{t("business.compliance.eliminatoryKo", { n: st.eliminatoryKo })}</p>}
                  {st.eliminatoryPending > 0 && <p className="mt-1 text-sm text-warn">{t("business.compliance.eliminatoryPending", { n: st.eliminatoryPending })}</p>}
                  {st.eliminatoryUnjustified > 0 && <p className="mt-1 text-sm text-danger" data-compliance="na-unjustified">{t("business.compliance.eliminatoryUnjustified", { n: st.eliminatoryUnjustified })}</p>}
                  {k === "global" && st.missing > 0 && <p className="mt-1 text-sm text-warn" data-compliance="missing">{t("business.compliance.missing", { n: st.missing })}</p>}
                  {k === "global" && st.total > 0 && <Badge tone={st.ready ? "ok" : "warn"}>{t(st.ready ? "business.compliance.ready" : "business.compliance.notReady")}</Badge>}
                </Card>;
              })}
            </div>
            {items.length === 0 ? <EmptyState title={t("business.compliance.empty")}>{t("business.compliance.emptyHint")}</EmptyState> : COMPLIANCE_CATEGORIES.map((cat) => {
              const rows = items.filter((c) => c.category === cat);
              if (rows.length === 0) return null;
              return <section key={cat} id={`matrice-${cat}`}>
                <h2 className="mb-2 text-sm font-semibold">{t(`enums.complianceCategory.${cat}`)} ({rows.length})</h2>
                <DataTable rows={rows} rowKey={(c) => String(c.id)} columns={[
                  { key: "n", header: "#", className: "w-10 tabular-nums", render: (c) => String(c.line_no) },
                  { key: "req", header: t("fields.requirement"), render: (c) => <>
                    {editable ? <EditRecordTrigger kind="complianceItem" title={t("business.compliance.edit")} initial={c} context={oppCtx} options={options}>
                      <span className="whitespace-pre-line">{String(c.requirement)}</span></EditRecordTrigger> : <span className="whitespace-pre-line">{String(c.requirement)}</span>}
                    {c.reference ? <span className="block text-xs text-muted">{String(c.reference)}</span> : null}
                    {c.eliminatory ? <Badge tone="danger">{t("fields.eliminatory")}</Badge> : null}</> },
                  { key: "resp", header: t("fields.response"), hideOnMobile: true, render: (c) => <span className="whitespace-pre-line text-sm">{String(c.response ?? "—")}
                    {c.evidence ? <span className="block text-xs text-muted">{t("fields.evidence")} : {String(c.evidence)}</span> : null}</span> },
                  ...(cat === "technique" ? [{ key: "cmp", header: t("business.compliance.comparison"), hideOnMobile: true, render: (c: R) => {
                    if (!c.requirement_id) return <span className="text-muted">—</span>;
                    const pick = picks.get(String(c.requirement_id)) ?? null;
                    const link = complianceLink(c.status as ComplianceStatus, pick);
                    // Audit 2026-12 : retenu (décision) ≠ moins-disant (calcul indicatif)
                    return <span className="text-sm" data-comparison={pick?.basis ?? "non"}>
                      {pick?.basis === "retenu" ? <><Badge tone="ok">{t("business.compare.selected")}</Badge> {link.response}{pick.conformity ? <> · <StatusBadge kind="complianceStatus" value={pick.conformity} /></> : null}
                        {pick.cheapestSupplier && pick.cheapestSupplier !== pick.supplier ? <span className="block text-xs text-muted">{t("business.compliance.cheapestOther", { supplier: pick.cheapestSupplier })}</span> : null}</>
                        : pick?.basis === "retenu_caduc" ? <span className="block text-xs font-medium text-warn" data-selection-stale>{t("business.compliance.selectionStale", { supplier: pick.supplier })}</span>
                        : pick ? <span className="text-muted">{t("business.compliance.cheapestOnly", { supplier: pick.supplier })}</span>
                        : <span className="text-muted">{t("business.compliance.noPick")}</span>}
                      {pick ? <span className="block text-xs text-muted">{t("business.compliance.offers", { n: pick.offers })}</span> : null}
                      {link.notAssessed && <span className="block text-xs font-medium text-warn" data-not-assessed>{t("business.compliance.notAssessed")}</span>}
                      {link.inconsistent && <span className="block text-xs font-medium text-danger" data-inconsistent>{t("business.compliance.inconsistent")}</span>}
                    </span>;
                  } }] : []),
                  { key: "own", header: t("fields.owner_id"), hideOnMobile: true, render: (c) => <>{String(c.owner_name ?? "—")}{c.due_date ? <span className="block text-xs text-muted">{d(c.due_date)}</span> : null}</> },
                  { key: "st", header: t("fields.status"), render: (c) => editable
                    ? <ComplianceStatusSelect id={String(c.id)} status={String(c.status)} label={t("business.compliance.statusOf", { n: Number(c.line_no) })} />
                    : <StatusBadge kind="complianceStatus" value={String(c.status)} /> },
                  ...(editable ? [{ key: "del", header: "", render: (c: R) => <RowDelete kind="complianceItem" id={String(c.id)} /> }] : []),
                ]} />
              </section>;
            })}
          </div>
        );
      })()}

      {tab === "consultation" && (
        <>
          {editable && <div className="mb-3 flex flex-wrap justify-end gap-2">
            <ConsultationPanel oppId={id} lots={(q.lots ?? []).map((l) => String(l.lot))} suppliers={options.suppliers ?? []} defaultTitle={t("business.consult.defaultTitle", { title: String(o.title) })} />
            <CreateRecordButton kind="rfq" title={t("business.newRfq")} label={t("business.newRfq")} context={oppCtx} variant="outline" /></div>}
          {(q.rfqs ?? []).length === 0 ? <EmptyState title={t("business.rfqsEmpty")} /> : (
            <div className="space-y-4">
              {q.rfqs!.map((r) => {
                const sups = q.suppliers!.filter((s) => s.rfq_id === r.id);
                return (
                  <Card key={String(r.id)}>
                    <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <h2 className="font-medium">{editable ? <EditRecordTrigger kind="rfq" title={String(r.title)} initial={r} context={oppCtx}>{String(r.title)}</EditRecordTrigger> : String(r.title)}</h2>
                        <p className="text-xs text-muted"><StatusBadge kind="rfqStatus" value={String(r.status)} /> {r.lot ? `· ${t("fields.lot")} ${r.lot}` : ""} {r.due_date ? `· ${t("business.dueIn", { date: d(r.due_date) })}` : ""}</p>
                        {r.conditions ? <p className="mt-1 whitespace-pre-wrap text-sm">{String(r.conditions)}</p> : null}
                        <a href={`/business/opportunities/${id}/export?type=rfq&r=${r.id}`} target="_blank" rel="noopener" className="mt-1 inline-block text-sm text-accent hover:underline">{t("business.consult.pdf")}</a>
                      </div>
                      {editable && <CreateRecordButton kind="rfqSupplier" title={t("business.addSupplier")} label={t("business.addSupplier")} size="sm" variant="outline"
                        context={{ rfq_id: String(r.id) }} options={options} />}
                    </div>
                    {sups.length > 0 && (
                      <DataTable rows={sups} rowKey={(s) => String(s.id)} columns={[
                        { key: "sup", header: t("fields.supplier_org_id"), render: (s) => <>
                          {editable ? <EditRecordTrigger kind="rfqSupplier" title={String(s.supplier_name)} initial={s} context={{ rfq_id: String(r.id) }} options={options}>{String(s.supplier_name)}</EditRecordTrigger> : String(s.supplier_name)}
                          {s.contact_name ? <span className="block text-xs text-muted">{String(s.contact_name)}</span> : null}
                        </> },
                        { key: "st", header: t("fields.status"), render: (s) => <StatusBadge kind="rfqSupplierStatus" value={String(s.status)} /> },
                        { key: "sent", header: t("fields.sent_on"), hideOnMobile: true, render: (s) => <>{d(s.sent_on)}{Number(s.reminder_count) > 0 ? <span className="block text-xs text-muted">{t("business.reminders", { count: Number(s.reminder_count) })} · {d(s.last_reminder_on)}</span> : null}</> },
                        { key: "next", header: t("business.followUp.next"), render: (s) => {
                          const f = followUp({ status: String(s.status), sent_on: (s.sent_iso as string | null) ?? null, last_reminder_on: (s.last_iso as string | null) ?? null, due_date: (r.due_iso as string | null) ?? null }, today);
                          if (s.status === "repondu" || s.status === "decline") return "—";
                          return <span data-follow={f.state} className={f.state === "en_retard" ? "text-danger" : f.state === "a_relancer" ? "text-warn" : undefined}>
                            {t(`business.followUp.state.${f.state}`)}{f.next ? ` · ${d(f.next)}` : ""}</span>;
                        } },
                        { key: "act", header: "", render: (s) => editable ? <span className="flex items-center gap-1"><SupplierSteps id={String(s.id)} status={String(s.status)} /><RowDelete kind="rfqSupplier" id={String(s.id)} /></span> : null },
                      ]} />
                    )}
                  </Card>
                );
              })}
            </div>
          )}
        </>
      )}

      {tab === "devis" && cmpData && (
        <>
          {editable && <div className="mb-3 flex flex-wrap justify-end gap-2">
            <QuoteImport oppId={id} suppliers={options.suppliers ?? []} rfqs={options.rfqs ?? []} defaultCurrency={String(o.currency)} />
            <CreateRecordButton kind="supplierQuote" title={t("business.newQuote")} label={t("business.newQuote")} variant="outline" context={oppCtx} options={options} />
          </div>}
          {cmpData.quotes.length === 0 ? <EmptyState title={t("business.quotesEmpty")} /> : (
            <div className="space-y-4">
              {cmpData.quotes.map((qt) => {
                const lines = cmpData.lines.filter((l) => l.quote_id === qt.id);
                return (
                  <Card key={qt.id}>
                    <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <h2 className="font-medium">{editable ? <EditRecordTrigger kind="supplierQuote" title={qt.supplier_name} initial={qt as R} context={oppCtx} options={options}>{qt.supplier_name}</EditRecordTrigger> : qt.supplier_name}</h2>
                        <p className="text-xs text-muted">{[qt.quote_ref, d(qt.quote_date), qt.currency, qt.incoterm, t("business.lines", { count: lines.length })].filter(Boolean).join(" · ")}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge kind="quoteStatus" value={String(qt.status)} />
                        {(() => {
                          const po = (q.quoteOrders ?? []).find((x) => x.source_quote_id === qt.id);
                          if (po) return <Link href={`/purchases/orders/${po.id}`} className="text-sm text-accent hover:underline">{t("business.toOrder.existing", { ref: String(po.reference) })}</Link>;
                          return o.project_id && qt.status === "valide" && can(user.role, "purchases.edit") ? <OrderFromQuoteButton quoteId={String(qt.id)} supplier={String(qt.supplier_name)} /> : null;
                        })()}
                        {qt.document_id ? <a href={`/documents/${qt.document_id}`} className="text-sm text-accent hover:underline">{t("business.downloadOriginal")}</a> : null}
                        {editable && <CreateRecordButton kind="quoteLine" title={t("business.addLine")} label={t("business.addLine")} size="sm" variant="outline"
                          context={{ quote_id: qt.id }} defaults={{ line_no: String(lines.length + 1) }} />}
                      </div>
                    </div>
                    {lines.length > 0 && (
                      <DataTable rows={lines} rowKey={(l) => l.id} columns={[
                        { key: "no", header: "#", className: "text-xs text-muted", render: (l) => l.line_no },
                        { key: "des", header: t("fields.designation"), render: (l) => <>
                          {l.reference ? <span className="font-mono text-xs text-muted">{l.reference} </span> : null}
                          {editable ? <EditRecordTrigger kind="quoteLine" title={l.designation} initial={l as R} context={{ quote_id: qt.id }}>{l.designation}</EditRecordTrigger> : l.designation}
                          {l.is_option ? <span className="ml-1"><Badge tone="info">{t("fields.is_option")}</Badge></span> : null}
                          {l.is_accessory ? <span className="ml-1"><Badge>{t("fields.is_accessory")}</Badge></span> : null}
                          {l.confidence !== null && Number(l.confidence) < 1 ? <span className="ml-1"><Badge tone="warn">{t("business.import.confidence")} {Math.round(Number(l.confidence) * 100)} %</Badge></span> : null}
                        </> },
                        { key: "qty", header: t("fields.quantity"), className: "text-right", render: (l) => num(l.quantity) },
                        { key: "pu", header: t("fields.unit_price"), className: "whitespace-nowrap text-right", render: (l) => money(l.unit_price, qt.currency) },
                        { key: "disc", header: t("fields.discount_pct"), hideOnMobile: true, className: "text-right", render: (l) => Number(l.discount_pct) ? `${num(l.discount_pct, 2)} %` : "—" },
                        { key: "del", header: "", render: (l) => editable ? <RowDelete kind="quoteLine" id={l.id} /> : null },
                      ]} />
                    )}
                  </Card>
                );
              })}
            </div>
          )}
        </>
      )}

      {tab === "comparatif" && cmp && cmpData && (() => {
        const target = /^[A-Z]{3}$/.test(sp.ccy ?? "") ? sp.ccy! : String(o.currency);
        const currencies = [...new Set([String(o.currency), ...cmpData.quotes.map((x) => x.currency)])];
        const reqOptions = cmpData.reqs.map((r) => ({ value: r.id, label: `${r.lot}.${r.line_no} ${r.designation}`.slice(0, 80) }));
        const matchByLine = new Map(cmpData.matches.map((m) => [m.quote_line_id, m]));
        const pending = cmpData.matches.filter((m) => !m.validated);
        const selectedOf = (reqId: string) => cmpData.reqs.find((r) => r.id === reqId)?.selected_quote_id ?? null;
        if (cmpData.quotes.length === 0 || cmpData.reqs.length === 0) return <EmptyState title={t("business.compare.noQuotes")} />;
        return (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <form method="get" className="flex items-center gap-2 text-sm">
                <input type="hidden" name="tab" value="comparatif" />
                <label htmlFor="ccy">{t("business.compare.currency")}</label>
                <select id="ccy" name="ccy" defaultValue={target} className="h-8 rounded-md border border-border bg-surface px-2">
                  {currencies.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
                <button type="submit" className={btn}>{t("common.apply")}</button>
              </form>
              {editable && <AutoMatchButton oppId={id} />}
              <a href={`/business/opportunities/${id}/export?type=comparison&ccy=${target}`} className={btn}>{t("business.compare.export")}</a>
              <Link href="/purchases?view=fx" className="text-sm text-accent hover:underline">{t("business.compare.addFx")}</Link>
            </div>
            {cmp.summaries.filter((s) => !s.rate).map((s) => (
              <Alert key={s.quote.id} tone="warn">{s.quote.supplier_name} : {t("business.compare.missingRate", { from: s.quote.currency, to: target })}</Alert>
            ))}
            {pending.length > 0 && <Alert tone="info">{t("business.compare.toValidate", { count: pending.length })}</Alert>}

            <div tabIndex={0} className="overflow-x-auto rounded-lg border border-border bg-surface focus-visible:outline-2 focus-visible:outline-accent">
              <table className="w-full text-sm">
                <thead className="bg-surface-2 text-left text-xs text-muted">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-medium">{t("business.compare.requirement")}</th>
                    {cmp.summaries.map((s) => { const qx = s.quote as unknown as R; return <th key={s.quote.id} scope="col" className="px-3 py-2 text-right font-medium">{s.quote.supplier_name}<span className="block font-normal">{s.quote.currency}</span>
                      {qx.status !== "valide" && <span className="block"><Badge tone="info">{t("business.compare.draftQuote")}</Badge></span>}
                      {/* Audit 2026-12 : conformité fournisseur non renseignée signalée */}
                      {!qx.conformity && <span className="block" data-conformity-missing><Badge tone="warn">{t("business.compare.conformityMissing")}</Badge></span>}</th>; })}
                  </tr>
                </thead>
                <tbody>
                  {cmp.rows.map((row) => (
                    <tr key={row.requirement.id} className="border-t border-border align-top">
                      <td className="px-3 py-2"><span className="font-mono text-xs text-muted">{row.requirement.lot}.{row.requirement.line_no}</span> {row.requirement.designation}
                        <span className="block text-xs text-muted">{num(row.requirement.quantity)} {row.requirement.unit}</span></td>
                      {cmp.summaries.map((s) => {
                        const cells = row.cells[s.quote.id] ?? [];
                        const valid = cells.filter((c) => c.validated);
                        return (
                          <td key={s.quote.id} className={cn("px-3 py-2 text-right", row.bestQuoteId === s.quote.id && "bg-ok/10")}>
                            {cells.length === 0 ? <Badge tone="danger">{t("business.compare.missing")}</Badge> : cells.map((c) => (
                              <div key={c.line.id} className={cn(!c.validated && "opacity-70")}>
                                {money(c.net.toString(), s.quote.currency)}
                                {c.converted && s.quote.currency !== target ? <span className="block text-xs text-muted">≈ {money(c.converted.toString(), target)}</span> : null}
                                <span className="flex flex-wrap justify-end gap-1">
                                  {row.bestQuoteId === s.quote.id && c.validated && <Badge tone="ok">{t("business.compare.best")}</Badge>}
                                  {selectedOf(row.requirement.id) === s.quote.id && c.validated && !c.line.is_option && <Badge tone="accent">{t("business.compare.selected")}</Badge>}
                                  {c.qtyMismatch && <Badge tone="warn">{t("business.compare.qtyMismatch")} {num(c.line.quantity)}</Badge>}
                                  {!c.validated && <Badge tone="info">{t(`enums.matchMethod.${c.method}`)}</Badge>}
                                  {c.line.is_option && <Badge>{t("fields.is_option")}</Badge>}
                                </span>
                              </div>
                            ))}
                            {valid.length > 1 && <Badge tone="warn">{t("business.compare.duplicate")}</Badge>}
                            {editable && (s.quote as unknown as R).status === "valide" && valid.filter((c) => !c.line.is_option).length === 1 && (
                              <SelectQuoteButton requirementId={row.requirement.id} quoteId={s.quote.id} selected={selectedOf(row.requirement.id) === s.quote.id}
                                label={t("business.compare.selectFor", { supplier: s.quote.supplier_name, req: `${row.requirement.lot}.${row.requirement.line_no}` })} />)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
                <tfoot className="border-t-2 border-border bg-surface-2 text-sm">
                  <tr>
                    <th scope="row" className="px-3 py-2 text-left font-medium">{t("business.compare.covered")}</th>
                    {cmp.summaries.map((s) => <td key={s.quote.id} className="px-3 py-2 text-right">{s.coveredCount} / {cmp.rows.length}</td>)}
                  </tr>
                  <tr>
                    <th scope="row" className="px-3 py-2 text-left font-medium">{t("business.compare.totalNet")}</th>
                    {cmp.summaries.map((s) => <td key={s.quote.id} className="px-3 py-2 text-right">{money(s.totalNet.toString(), s.quote.currency)}</td>)}
                  </tr>
                  <tr>
                    <th scope="row" className="px-3 py-2 text-left font-medium">{t("business.compare.totalConverted")} ({target})</th>
                    {cmp.summaries.map((s) => <td key={s.quote.id} className="px-3 py-2 text-right font-semibold">
                      {s.totalConverted ? money(s.totalConverted.toString(), target) : <Badge tone="warn">{t("business.compare.missingRate", { from: s.quote.currency, to: target })}</Badge>}
                      {s.rate && s.quote.currency !== target ? <span className="block text-xs font-normal text-muted">{t("business.compare.rateUsed", { rate: s.rate.rate.toString(), date: d(s.rate.date), source: s.rate.source })}</span> : null}
                    </td>)}
                  </tr>
                  <tr>
                    <th scope="row" className="px-3 py-2 text-left font-medium">{t("business.compare.conditions")}</th>
                    {cmp.summaries.map((s) => {
                      const qt = s.quote as unknown as R;
                      return <td key={s.quote.id} className="px-3 py-2 text-right text-xs">
                        {[qt.incoterm, qt.lead_time_days !== null ? `${t("fields.lead_time_days")} ${qt.lead_time_days}` : null,
                          qt.warranty_months !== null ? `${t("fields.warranty_months")} ${qt.warranty_months}` : null,
                          qt.payment_terms, qt.training_included ? t("fields.training_included_hint") : null, qt.transport_included ? t("fields.transport_included_hint") : null,
                          qt.validity_date ? `${t("fields.validity_date")} ${d(qt.validity_date)}` : null].filter(Boolean).map((x) => <span key={String(x)} className="block">{String(x)}</span>)}
                      </td>;
                    })}
                  </tr>
                </tfoot>
              </table>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              {cmp.summaries.map((s) => {
                const toReview = cmpData.lines.filter((l) => l.quote_id === s.quote.id && (!matchByLine.has(l.id) || !matchByLine.get(l.id)!.validated));
                const hasDraft = s.missing.length > 0 || cmp.rows.some((r) => r.bestQuoteId && r.bestQuoteId !== s.quote.id);
                if (!hasDraft && toReview.length === 0 && s.duplicates.length === 0 && s.options.length === 0) return null;
                return (
                  <Card key={s.quote.id}>
                    <h2 className="mb-2 text-sm font-semibold">{s.quote.supplier_name}</h2>
                    {s.missing.length > 0 && <p className="text-sm"><span className="font-medium">{t("business.compare.missingLines")} :</span> {s.missing.map((r) => `${r.lot}.${r.line_no}`).join(", ")}</p>}
                    {s.duplicates.length > 0 && <p className="text-sm"><span className="font-medium">{t("business.compare.duplicates")} :</span> {s.duplicates.map((r) => `${r.lot}.${r.line_no}`).join(", ")}</p>}
                    {s.options.length > 0 && <p className="text-sm"><span className="font-medium">{t("business.compare.options")} :</span> {s.options.map((l) => l.designation).join(", ")}</p>}
                    {toReview.length > 0 && (
                      <ul className="mt-2 space-y-2 border-t border-border pt-2 text-sm">
                        {toReview.map((l) => {
                          const m = matchByLine.get(l.id);
                          const req = m ? cmpData.reqs.find((r) => r.id === m.requirement_id) : null;
                          return (
                            <li key={l.id}>
                              <p>{l.designation} <span className="text-xs text-muted">· {money(l.unit_price, s.quote.currency)}</span></p>
                              <p className="text-xs text-muted">{req ? `→ ${req.lot}.${req.line_no} ${req.designation} (${t(`enums.matchMethod.${m!.method}`)}${m!.score !== null ? ` ${Math.round(Number(m!.score) * 100)} %` : ""})` : t("business.compare.unmatched")}</p>
                              {editable && <MatchControls lineId={l.id} matched={!!m} validated={!!m?.validated} requirementId={m?.requirement_id ?? null} requirements={reqOptions} />}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {hasDraft && (
                      <details className="mt-3">
                        <summary className="cursor-pointer text-sm text-accent">{t("business.compare.draft")}</summary>
                        <p className="my-2 text-xs text-muted">{t("business.compare.draftHint")}</p>
                        <CopyDraft text={negotiationDraft(s, cmp.rows, String(o.title), locale)} />
                      </details>
                    )}
                  </Card>
                );
              })}
            </div>
          </div>
        );
      })()}

      {tab === "offre" && (() => {
        const versions = q.versions ?? [];
        const v = versions.find((x) => x.id === sp.v) ?? versions[0];
        const lines = q.lines ?? [];
        const canBest = !!(q.meta?.[0]?.canBest);
        const draft = v?.status === "brouillon";
        const ccy = String(v?.currency ?? o.currency);
        const totals = v && lines.length ? proposalTotals(v as never, lines as never) : null;
        return (
          <div className="space-y-4">
            {editable && <NewVersionButtons oppId={id} hasVersions={versions.length > 0} canBest={canBest} />}
            {!v ? <EmptyState title={t("business.offer.empty")} /> : (
              <>
                <div className="flex flex-wrap gap-1.5">
                  {versions.map((x) => (
                    <Link key={String(x.id)} href={`?tab=offre&v=${x.id}`} aria-current={x.id === v.id ? "true" : undefined}
                      className={cn("rounded-full border px-2.5 py-1 text-xs", x.id === v.id ? "border-accent bg-accent/10" : "border-border hover:bg-surface-2")}>
                      {t("business.offer.version", { n: Number(x.version_no) })} · {t(`enums.proposalStatus.${x.status}`)}
                    </Link>
                  ))}
                </div>
                <Card>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h2 className="font-medium">{t("business.offer.version", { n: Number(v.version_no) })} <StatusBadge kind="proposalStatus" value={String(v.status)} /></h2>
                      {v.status === "validee"
                        ? <p className="text-xs text-muted">{t("business.offer.validated", { name: String(v.validator ?? ""), date: d(v.validated_at) })} — {t("business.offer.immutable")}</p>
                        : <p className="text-xs text-muted">{ccy} · {t("fields.risk_pct")} {num(v.risk_pct, 2)} %{v.validity_days ? ` · ${t("fields.validity_days")} ${v.validity_days}` : ""}</p>}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <a href={`/business/opportunities/${id}/export?type=offer&v=${v.id}`} className={btn}>{t("business.offer.export")}</a>
                      <span className="inline-flex items-center gap-1 text-sm" id="offre-client">{t("business.offerDoc.download")} :
                        {(["pdf", "docx", "xlsx"] as const).map((f) => <a key={f} href={`/business/opportunities/${id}/export?type=client_offer&format=${f}&v=${v.id}`}
                          target={f === "pdf" ? "_blank" : undefined} rel="noopener" className="text-accent hover:underline">{t(`business.offerDoc.format.${f}`)}</a>)}</span>
                      {draft && editable && <>
                        <EditRecordTrigger kind="proposalVersion" title={t("business.offer.header")} initial={v} className={btn}>{t("business.offer.editHeader")}</EditRecordTrigger>
                        <CreateRecordButton kind="proposalLine" title={t("business.addLine")} label={t("business.addLine")} size="sm" variant="outline"
                          context={{ version_id: String(v.id) }} defaults={{ line_no: String(lines.length + 1), purchase_currency: ccy }} />
                        <ValidateVersionButton versionId={String(v.id)} />
                      </>}
                    </div>
                  </div>
                </Card>
                {lines.length > 0 && (
                  <DataTable rows={lines} rowKey={(l) => String(l.id)} columns={[
                    { key: "no", header: "#", className: "text-xs text-muted", render: (l) => String(l.line_no) },
                    { key: "des", header: t("fields.designation"), render: (l) => draft && editable
                      ? <EditRecordTrigger kind="proposalLine" title={String(l.designation)} initial={l} context={{ version_id: String(v.id) }}>{String(l.designation)}</EditRecordTrigger> : String(l.designation) },
                    { key: "qty", header: t("fields.quantity"), className: "text-right", render: (l) => num(l.quantity) },
                    { key: "pa", header: t("fields.unit_purchase"), hideOnMobile: true, className: "whitespace-nowrap text-right",
                      render: (l) => <>{money(l.unit_purchase, String(l.purchase_currency))}{l.purchase_currency !== ccy ? <span className="block text-xs text-muted">× {Number(l.fx_rate)}</span> : null}</> },
                    { key: "fc", header: `${t("fields.freight_pct")} / ${t("fields.customs_pct")}`, hideOnMobile: true, className: "text-right", render: (l) => `${num(l.freight_pct, 2)} / ${num(l.customs_pct, 2)} %` },
                    { key: "landed", header: t("business.offer.landed"), className: "whitespace-nowrap text-right", render: (l) => money(lineCosting(l as never).landedUnit.toString(), ccy) },
                    { key: "m", header: t("fields.margin_pct"), className: "text-right", render: (l) => `${num(l.margin_pct, 2)} %` },
                    { key: "price", header: t("business.offer.price"), className: "whitespace-nowrap text-right font-medium", render: (l) => money(lineSale(l as never, ccy).unit.toString(), ccy) },
                    { key: "del", header: "", render: (l) => draft && editable ? <RowDelete kind="proposalLine" id={String(l.id)} /> : null },
                  ]} />
                )}
                {totals && (
                  <Card>
                    <h2 className="mb-2 text-sm font-semibold">{t("business.offer.totals")} ({ccy})</h2>
                    <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
                      {[
                        [t("business.offer.linesCost"), money(totals.linesCost.toString(), ccy)], [t("business.offer.linesPrice"), money(totals.linesPrice.toString(), ccy)],
                        [t("business.offer.fixed"), money(totals.fixed.toString(), ccy)], [t("business.offer.risk"), money(totals.risk.toString(), ccy)],
                        [t("business.offer.totalCost"), money(totals.totalCost.toString(), ccy)], [t("business.offer.totalPrice"), money(totals.totalPrice.toString(), ccy)],
                        [t("business.offer.margin"), money(totals.margin.toString(), ccy)],
                        [t("business.offer.marginRate"), totals.marginRate ? `${num(totals.marginRate.mul(100).toString(), 1)} %` : "—"],
                      ].map(([k, val]) => <div key={k}><dt className="text-xs text-muted">{k}</dt><dd className="font-medium">{val}</dd></div>)}
                    </dl>
                  </Card>
                )}
              </>
            )}
          </div>
        );
      })()}
    </>
  );
}
