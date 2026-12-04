import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { Download, ExternalLink, FileText } from "lucide-react";
import { DataTable } from "@/components/list/data-table";
import { CreateRecordButton, EditRecordTrigger } from "@/components/records/record-panel";
import { StatusBadge } from "@/components/status-badges";
import { Alert, Badge, Card, EmptyState } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { costLineAmounts, negotiationDraft, proposalTotals, quoteTotals } from "@/lib/domain/business";
import type { OppStage } from "@/lib/domain/enums";
import { loadComparison } from "@/lib/queries/business";
import { loadOptions } from "@/lib/queries/options";
import { cn } from "@/lib/utils";
import {
  AddQuoteToProposal, AutoMatchButton, ConvertButton, CopyDraft, DeleteButton, ManualMatch, MatchDecision, NewVersionButton,
  ProposalStatusButtons, QuoteImport, StageChanger, TabLink,
} from "./business-client";

const TABS = ["synthese", "ao", "consultations", "comparatif", "offre"] as const;
type Tab = (typeof TABS)[number];
type R = Record<string, unknown>;
const S = (v: unknown) => (v === null || v === undefined ? "" : String(v));
/** Taux de change lisible : 196.00000000 → 196 ; 0.91500000 → 0.915 */
const rate = (v: unknown) => S(v).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");

export default async function OpportunityPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; rfq?: string; v?: string }>;
}) {
  const user = await requirePage("business.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const sp = await searchParams;
  const tab: Tab = TABS.includes(sp.tab as Tab) ? (sp.tab as Tab) : "synthese";
  const t = await getTranslations();
  const fmt = await getFormatter();
  const d = (v: unknown) => (v ? fmt.dateTime(new Date(S(v)), { dateStyle: "medium" }) : "—");
  const num = (v: unknown, digits = 2) => (v === null || v === undefined || v === "" ? "—" : fmt.number(Number(v), { minimumFractionDigits: digits, maximumFractionDigits: digits }));
  const cur = (v: unknown, c: string) => (v === null || v === undefined ? "—" : `${num(v)} ${c}`);
  const canEdit = can(user.role, "business.edit");
  const canConvert = can(user.role, "projects.create");

  const data = await dbAsCurrentUser(async (tx) => {
    const [o] = await tx`
      SELECT o.*, o.estimated_amount::text AS estimated_amount, c.name AS client_name, le.code AS entity_code, le.name AS entity_name,
             u.full_name AS owner_name, p.code AS project_code
      FROM opportunities o JOIN legal_entities le ON le.id = o.legal_entity_id
      LEFT JOIN organizations c ON c.id = o.client_org_id LEFT JOIN users u ON u.id = o.owner_id
      LEFT JOIN projects p ON p.id = o.converted_project_id
      WHERE o.id = ${id}`;
    if (!o) return null;
    const options = canEdit ? await loadOptions(tx, ["entities", "organizations", "users"]) : {};
    const [tender] = await tx`SELECT t.*, b.name AS buyer_name FROM tenders t LEFT JOIN organizations b ON b.id = t.buyer_org_id WHERE t.opportunity_id = ${id}`;
    const rfqs = await tx`SELECT * FROM rfqs WHERE opportunity_id = ${id} ORDER BY created_at`;
    const q: Record<string, R[]> = {};
    let cmp: Awaited<ReturnType<typeof loadComparison>> = null;
    if (tab === "synthese") {
      q.history = await tx`SELECT h.*, u.full_name AS author FROM opportunity_stage_history h LEFT JOIN users u ON u.id = h.changed_by
                           WHERE h.opportunity_id = ${id} ORDER BY h.id DESC LIMIT 30`;
    } else if (tab === "consultations") {
      q.requirements = await tx`SELECT * FROM requirements WHERE opportunity_id = ${id} ORDER BY rfq_id, line_no`;
      q.suppliers = await tx`SELECT rs.*, s.name AS supplier_name FROM rfq_suppliers rs JOIN organizations s ON s.id = rs.supplier_org_id WHERE rs.opportunity_id = ${id} ORDER BY s.name`;
      q.quotes = await tx`SELECT sq.*, sq.fx_rate::text AS fx_rate, sq.freight_amount::text AS freight_amount, sq.customs_rate_pct::text AS customs_rate_pct,
                                 sq.delivery_weeks::text AS delivery_weeks, s.name AS supplier_name, doc.filename
                          FROM supplier_quotes sq JOIN organizations s ON s.id = sq.supplier_org_id LEFT JOIN documents doc ON doc.id = sq.document_id
                          WHERE sq.opportunity_id = ${id} ORDER BY s.name, sq.created_at`;
      q.lines = await tx`SELECT *, quantity::text AS quantity, unit_price::text AS unit_price, discount_pct::text AS discount_pct, tax_rate_pct::text AS tax_rate_pct,
                                confidence::text AS confidence FROM quote_lines WHERE opportunity_id = ${id} ORDER BY quote_id, line_no`;
    } else if (tab === "comparatif") {
      const rfqId = rfqs.find((r) => r.id === sp.rfq)?.id ?? rfqs[0]?.id;
      if (rfqId) cmp = await loadComparison(tx, rfqId);
    } else if (tab === "offre") {
      q.versions = await tx`SELECT pv.*, pv.total_cost::text AS total_cost, pv.total_sale::text AS total_sale, u.full_name AS validated_by_name
                            FROM proposal_versions pv LEFT JOIN users u ON u.id = pv.validated_by WHERE pv.opportunity_id = ${id} ORDER BY version_no DESC`;
      const vid = S((q.versions.find((v) => v.id === sp.v) ?? q.versions[0])?.id);
      q.plines = vid ? await tx`SELECT pl.*, pl.quantity::text AS quantity, pl.unit_cost::text AS unit_cost, pl.fx_rate::text AS fx_rate, pl.margin_pct::text AS margin_pct,
                                        ql.source_row, sq.document_id
                                 FROM proposal_lines pl LEFT JOIN quote_lines ql ON ql.id = pl.quote_line_id LEFT JOIN supplier_quotes sq ON sq.id = ql.quote_id
                                 WHERE pl.version_id = ${vid} ORDER BY pl.line_no` : [];
      q.quoteOptions = await tx`SELECT sq.id AS value, s.name || coalesce(' — ' || sq.reference, '') || ' (' || sq.currency || ')' AS label
                                FROM supplier_quotes sq JOIN organizations s ON s.id = sq.supplier_org_id
                                WHERE sq.opportunity_id = ${id} AND sq.status <> 'ecarte' ORDER BY s.name`;
    }
    return { o, options, tender, rfqs, q, cmp };
  });
  if (!data) notFound();
  const { o, options, tender, rfqs, q, cmp } = data;
  const stage = o.stage as OppStage;
  const currency = S(o.currency);
  const oppCtx = { opportunity_id: id };
  const today = new Date().toISOString().slice(0, 10);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-mono text-xs text-muted"><Link href="/business" className="hover:underline">{t("business.title")}</Link> / {S(o.code)}</p>
          <h1 className="mt-1 text-xl font-semibold tracking-tight">{S(o.title)}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted">
            <StatusBadge kind="oppStage" value={stage} />
            {!!o.go_decision && <Badge tone={o.go_decision === "go" ? "ok" : "neutral"}>{o.go_decision === "go" ? "Go" : "No-Go"}</Badge>}
            {!!o.client_name && <span>{S(o.client_name)}</span>}
            <span>· {S(o.entity_code)}</span>
            {!!o.country && <span>· {S(o.country)}</span>}
          </div>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          {o.converted_project_id ? (
            <Link href={`/projects/${S(o.converted_project_id)}`} className="inline-flex h-8 items-center gap-1 rounded-md border border-ok/40 bg-ok/10 px-3 text-sm text-ok hover:underline">
              {t("business.projectLink", { code: S(o.project_code) })}
            </Link>
          ) : stage === "gagne" && canConvert && <ConvertButton id={id} />}
          {canEdit && <StageChanger id={id} stage={stage} />}
          {canEdit && (
            <EditRecordTrigger kind="opportunity" title={t("business.edit")} initial={o as R} options={options}
              className="inline-flex h-8 items-center rounded-md border border-border bg-surface px-3 text-sm hover:bg-surface-2">{t("common.edit")}</EditRecordTrigger>
          )}
        </div>
      </div>

      <nav className="mb-5 flex gap-1 overflow-x-auto border-b border-border" aria-label={t("business.title")}>
        {TABS.map((x) => <TabLink key={x} href={`/business/${id}?tab=${x}`} current={tab === x}>{t(`business.tabs.${x}`)}</TabLink>)}
      </nav>

      {tab === "synthese" && (
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="space-y-4 lg:col-span-2">
            {!o.next_action && OPEN(stage) && <Alert tone="warn">{t("business.noNextActionWarn")}</Alert>}
            <Card>
              <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                {[
                  [t("fields.client_org_id"), S(o.client_name) || "—"], [t("projects.entity"), `${S(o.entity_code)} — ${S(o.entity_name)}`],
                  [t("business.owner"), S(o.owner_name) || "—"], [t("fields.source"), t(`enums.oppSource.${S(o.source)}`)],
                  [t("fields.project_type"), t(`enums.projectType.${S(o.project_type)}`)],
                  [t("fields.estimated_amount"), cur(o.estimated_amount, currency)],
                  [t("fields.probability"), o.probability === null ? "—" : `${S(o.probability)} %`],
                  [t("fields.expected_decision_date"), d(o.expected_decision_date)],
                  [t("fields.next_action"), o.next_action ? `${S(o.next_action)}${o.next_action_date ? ` — ${d(o.next_action_date)}` : ""}` : "—"],
                  [t("business.outcome"), S(o.outcome_reason) || "—"],
                ].map(([k, v]) => <div key={k}><dt className="text-xs text-muted">{k}</dt><dd className={cn(k === t("fields.next_action") && o.next_action_date && S(o.next_action_date) < today && "text-danger")}>{v}</dd></div>)}
              </dl>
              {!!o.description && <p className="mt-4 whitespace-pre-wrap border-t border-border pt-3 text-sm">{S(o.description)}</p>}
            </Card>
            {tender && (
              <Card>
                <h2 className="mb-1 text-sm font-semibold">{t("business.tabs.ao")}</h2>
                <p className="text-sm">{S(tender.object)}</p>
                <p className="mt-1 flex flex-wrap gap-2 text-xs text-muted">
                  <StatusBadge kind="eligibility" value={S(tender.eligibility)} />
                  {!!tender.deadline_date && <span>{t("business.deadline")} : {d(tender.deadline_date)}{tender.deadline_time ? ` ${S(tender.deadline_time).slice(0, 5)}` : ""}</span>}
                </p>
              </Card>
            )}
          </div>
          <Card>
            <h2 className="mb-2 text-sm font-semibold">{t("business.history")}</h2>
            <ol className="space-y-2 text-sm">
              {(q.history ?? []).map((h) => (
                <li key={S(h.id)}>
                  <span className="text-xs text-muted">{fmt.dateTime(new Date(S(h.changed_at)), { dateStyle: "short", timeStyle: "short" })} · {S(h.author) || "—"}</span>
                  <p>{h.from_stage ? `${t(`enums.oppStage.${S(h.from_stage)}`)} → ` : ""}{t(`enums.oppStage.${S(h.to_stage)}`)}</p>
                  {!!h.reason && <p className="text-xs text-muted">« {S(h.reason)} »</p>}
                </li>
              ))}
            </ol>
          </Card>
        </div>
      )}

      {tab === "ao" && (tender ? (
        <Card>
          <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="font-medium">{S(tender.object)}</p>
              <p className="text-xs text-muted">{[tender.reference, tender.buyer_name, tender.country, tender.funding].filter(Boolean).map(S).join(" · ")}</p>
            </div>
            {canEdit && <EditRecordTrigger kind="tender" title={t("business.editTender")} initial={tender as R} context={oppCtx} options={options}
              className="inline-flex h-8 items-center rounded-md border border-border bg-surface px-3 text-sm hover:bg-surface-2">{t("common.edit")}</EditRecordTrigger>}
          </div>
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div><dt className="text-xs text-muted">{t("business.deadline")}</dt>
              <dd className={cn(tender.deadline_date && S(tender.deadline_date) < today && "text-danger")}>{d(tender.deadline_date)}{tender.deadline_time ? ` ${S(tender.deadline_time).slice(0, 5)} (${t("business.buyerLocalTime")})` : ""}</dd></div>
            <div><dt className="text-xs text-muted">{t("fields.eligibility")}</dt><dd><StatusBadge kind="eligibility" value={S(tender.eligibility)} /></dd></div>
            {!!tender.source_url && <div className="sm:col-span-2"><dt className="text-xs text-muted">{t("fields.source_url")}</dt>
              <dd><a href={S(tender.source_url)} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-accent hover:underline">{S(tender.source_url)}<ExternalLink className="h-3 w-3" aria-hidden /></a></dd></div>}
            {[["criteria", tender.criteria], ["eligibility_notes", tender.eligibility_notes], ["documents_note", tender.documents_note]].filter(([, v]) => v).map(([k, v]) => (
              <div key={S(k)} className="sm:col-span-2"><dt className="text-xs text-muted">{t(`fields.${S(k)}`)}</dt><dd className="whitespace-pre-wrap">{S(v)}</dd></div>
            ))}
          </dl>
        </Card>
      ) : (
        <EmptyState title={t("business.noTender")} action={canEdit && <CreateRecordButton kind="tender" title={t("business.newTender")} label={t("business.newTender")} context={oppCtx} options={options} />}>
          {t("business.noTenderHint")}
        </EmptyState>
      ))}

      {tab === "consultations" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted">{t("business.consultationsHint")}</p>
            {canEdit && <CreateRecordButton kind="rfq" title={t("business.newRfq")} label={t("business.newRfq")} context={oppCtx} />}
          </div>
          {rfqs.length === 0 && <EmptyState title={t("business.noRfq")} />}
          {rfqs.map((r) => {
            const reqs = (q.requirements ?? []).filter((x) => x.rfq_id === r.id);
            const sups = (q.suppliers ?? []).filter((x) => x.rfq_id === r.id);
            const quotes = (q.quotes ?? []).filter((x) => x.rfq_id === r.id);
            const rctx = { ...oppCtx, rfq_id: S(r.id) };
            return (
              <Card key={S(r.id)}>
                <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h2 className="font-semibold">{S(r.title)}{!!r.lot && <span className="font-normal text-muted"> · {S(r.lot)}</span>}</h2>
                    <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted"><StatusBadge kind="rfqStatus" value={S(r.status)} />
                      {!!r.due_date && <span>{t("fields.due_date")} : {d(r.due_date)}</span>}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Link href={`/business/${id}?tab=comparatif&rfq=${S(r.id)}`} className="inline-flex h-8 items-center rounded-md border border-border bg-surface px-3 text-sm hover:bg-surface-2">{t("business.tabs.comparatif")}</Link>
                    {canEdit && <EditRecordTrigger kind="rfq" title={t("business.editRfq")} initial={r as R} context={oppCtx}
                      className="inline-flex h-8 items-center rounded-md border border-border bg-surface px-3 text-sm hover:bg-surface-2">{t("common.edit")}</EditRecordTrigger>}
                  </div>
                </div>

                <section className="mb-4">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">{t("business.requirements")} <Badge>{reqs.length}</Badge></h3>
                    {canEdit && <CreateRecordButton kind="requirement" title={t("business.newRequirement")} label={t("common.add")} size="sm" variant="outline" context={rctx} />}
                  </div>
                  {reqs.length === 0 ? <p className="text-sm text-muted">{t("business.noRequirement")}</p> : (
                    <DataTable rows={reqs} rowKey={(x) => S(x.id)} columns={[
                      { key: "n", header: "N°", className: "w-10 text-muted", render: (x) => S(x.line_no) },
                      { key: "d", header: t("fields.designation"), render: (x) => canEdit
                        ? <EditRecordTrigger kind="requirement" title={t("business.editRequirement")} initial={x} context={rctx}>{S(x.designation)}</EditRecordTrigger>
                        : S(x.designation) },
                      { key: "r", header: t("fields.reference"), hideOnMobile: true, className: "font-mono text-xs", render: (x) => S(x.reference) || "—" },
                      { key: "q", header: t("fields.quantity"), className: "text-right whitespace-nowrap", render: (x) => `${num(x.quantity, 0)} ${S(x.unit)}` },
                      ...(canEdit ? [{ key: "del", header: "", className: "w-10", render: (x: R) => <DeleteButton kind="requirement" id={S(x.id)} /> }] : []),
                    ]} />
                  )}
                </section>

                <section className="mb-4">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">{t("business.suppliers")} <Badge>{sups.length}</Badge></h3>
                    {canEdit && <CreateRecordButton kind="rfqSupplier" title={t("business.newSupplier")} label={t("common.add")} size="sm" variant="outline" context={rctx} options={options} />}
                  </div>
                  {sups.length === 0 ? <p className="text-sm text-muted">{t("business.noSupplier")}</p> : (
                    <ul className="divide-y divide-border text-sm">
                      {sups.map((s) => {
                        const late = s.status !== "repondu" && s.status !== "decline" && r.due_date && S(r.due_date) < today;
                        return (
                          <li key={S(s.id)} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                            {canEdit ? <EditRecordTrigger kind="rfqSupplier" title={t("business.editSupplier")} initial={s} context={rctx} options={options}>{S(s.supplier_name)}</EditRecordTrigger> : <span>{S(s.supplier_name)}</span>}
                            <span className="flex flex-wrap items-center gap-2 text-xs text-muted">
                              <StatusBadge kind="rfqSupplierStatus" value={S(s.status)} />
                              {!!late && <Badge tone="danger">{t("business.noAnswer")}</Badge>}
                              {!!s.sent_on && <span>{t("business.sentOn", { date: d(s.sent_on) })}</span>}
                              {!!s.last_reminder_on && <span>{t("business.remindedOn", { date: d(s.last_reminder_on) })}</span>}
                              {canEdit && <DeleteButton kind="rfqSupplier" id={S(s.id)} />}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>

                <section>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">{t("business.quotes")} <Badge>{quotes.length}</Badge></h3>
                    {canEdit && (
                      <span className="flex flex-wrap gap-2">
                        <QuoteImport opportunityId={id} rfqId={S(r.id)} suppliers={options.organizations ?? []} defaultCurrency={currency} />
                        <CreateRecordButton kind="supplierQuote" title={t("business.newQuote")} label={t("business.manualQuote")} size="sm" variant="outline"
                          context={rctx} options={options} defaults={{ currency }} />
                      </span>
                    )}
                  </div>
                  {quotes.length === 0 ? <p className="text-sm text-muted">{t("business.noQuote")}</p> : (
                    <div className="space-y-2">
                      {quotes.map((sq) => {
                        const ls = (q.lines ?? []).filter((l) => l.quote_id === sq.id);
                        const tot = quoteTotals(ls as never, sq as never);
                        const qctx = { ...oppCtx, quote_id: S(sq.id) };
                        return (
                          <details key={S(sq.id)} className="rounded border border-border">
                            <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                              <span className="font-medium">{S(sq.supplier_name)}{!!sq.reference && <span className="font-normal text-muted"> · {S(sq.reference)}</span>}
                                {!!sq.is_variant && <Badge tone="info">{t("business.variant")} {S(sq.variant_label)}</Badge>}</span>
                              <span className="flex flex-wrap items-center gap-2 text-xs text-muted">
                                <StatusBadge kind="quoteStatus" value={S(sq.status)} />
                                <StatusBadge kind="conformity" value={S(sq.conformity)} />
                                <span>{t("business.linesCount", { count: ls.length })}</span>
                                <span className="font-medium text-fg">{cur(tot.net, S(sq.currency))}</span>
                                {S(sq.currency) !== currency && <span>≈ {cur(tot.netRef, currency)}</span>}
                              </span>
                            </summary>
                            <div className="space-y-2 border-t border-border p-3">
                              <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                                {!!sq.filename && <a href={`/api/documents/${S(sq.document_id)}`} className="inline-flex items-center gap-1 text-accent hover:underline"><FileText className="h-3.5 w-3.5" aria-hidden />{S(sq.filename)}</a>}
                                <span>{t("business.fxLine", { from: S(sq.currency), to: currency, rate: rate(sq.fx_rate) })}{sq.fx_date ? ` (${d(sq.fx_date)})` : ""}{sq.fx_source ? ` — ${S(sq.fx_source)}` : ""}</span>
                                {S(sq.currency) !== currency && rate(sq.fx_rate) === "1" && <Badge tone="warn">{t("business.fxMissing")}</Badge>}
                                {canEdit && <EditRecordTrigger kind="supplierQuote" title={t("business.editQuote")} initial={sq} context={rctx} options={options}
                                  className="text-accent hover:underline">{t("business.editQuote")}</EditRecordTrigger>}
                                {canEdit && <DeleteButton kind="supplierQuote" id={S(sq.id)} />}
                              </div>
                              {ls.length > 0 && (
                                <DataTable rows={ls} rowKey={(l) => S(l.id)} columns={[
                                  { key: "n", header: "N°", className: "w-10 text-muted", render: (l) => S(l.line_no) },
                                  { key: "d", header: t("fields.designation"), render: (l) => (
                                    <>
                                      {canEdit ? <EditRecordTrigger kind="quoteLine" title={t("business.editLine")} initial={l} context={qctx}>{S(l.designation)}</EditRecordTrigger> : S(l.designation)}
                                      <span className="flex flex-wrap gap-1 text-xs text-muted">
                                        {!!l.reference && <span className="font-mono">{S(l.reference)}</span>}
                                        {!!l.is_option && <Badge tone="info">{t("fields.is_option")}</Badge>}
                                        {!!l.is_accessory && <Badge>{t("fields.is_accessory")}</Badge>}
                                        {!!l.source_row && <span title={S(l.source_text)}>{t("business.sourceRow", { row: S(l.source_row) })}</span>}
                                      </span>
                                    </>) },
                                  { key: "q", header: t("fields.quantity"), className: "text-right", render: (l) => `${num(l.quantity, 0)} ${S(l.unit)}` },
                                  { key: "p", header: t("fields.unit_price"), className: "text-right whitespace-nowrap", render: (l) => <>{num(l.unit_price)}{Number(l.discount_pct) > 0 && <span className="block text-xs text-muted">−{num(l.discount_pct, 0)} %</span>}</> },
                                  { key: "c", header: t("business.confidence"), hideOnMobile: true, render: (l) => l.confidence === null ? <span className="text-xs text-muted">{t("business.manual")}</span>
                                    : <Badge tone={Number(l.confidence) >= 0.8 ? "ok" : Number(l.confidence) >= 0.6 ? "warn" : "danger"}>{Math.round(Number(l.confidence) * 100)} %</Badge> },
                                  ...(canEdit ? [{ key: "del", header: "", className: "w-10", render: (l: R) => <DeleteButton kind="quoteLine" id={S(l.id)} /> }] : []),
                                ]} />
                              )}
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                {canEdit ? <CreateRecordButton kind="quoteLine" title={t("business.newLine")} label={t("business.newLine")} size="sm" variant="ghost" context={qctx} /> : <span />}
                                <span className="text-muted">{t("business.quoteTotals", { net: cur(tot.net, S(sq.currency)), tax: cur(tot.tax, S(sq.currency)), options: cur(tot.options, S(sq.currency)) })}</span>
                              </div>
                            </div>
                          </details>
                        );
                      })}
                    </div>
                  )}
                </section>
              </Card>
            );
          })}
        </div>
      )}

      {tab === "comparatif" && (rfqs.length === 0 || !cmp ? <EmptyState title={t("business.noRfq")} /> : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <nav className="flex flex-wrap gap-1" aria-label={t("business.consultations")}>
              {rfqs.map((r) => (
                <Link key={S(r.id)} href={`/business/${id}?tab=comparatif&rfq=${S(r.id)}`} aria-current={cmp.rfq.id === r.id ? "page" : undefined}
                  className={cn("rounded-md border px-3 py-1 text-sm", cmp.rfq.id === r.id ? "border-accent bg-accent/10" : "border-border hover:bg-surface-2")}>{S(r.lot ?? r.title)}</Link>
              ))}
            </nav>
            <span className="flex flex-wrap gap-2">
              {canEdit && <AutoMatchButton rfqId={cmp.rfq.id} />}
              <a href={`/api/business/rfqs/${cmp.rfq.id}/comparison`} className="inline-flex h-8 items-center gap-1 rounded-md border border-border bg-surface px-3 text-sm hover:bg-surface-2">
                <Download className="h-4 w-4" aria-hidden />{t("business.exportXlsx")}</a>
            </span>
          </div>
          {cmp.reqs.length === 0 || cmp.quotes.length === 0 ? <Alert tone="info">{t("business.cmpNeedsData")}</Alert> : (
            <>
              <p className="text-xs text-muted">{t("business.cmpLegend", { currency })}</p>
              <div className="overflow-x-auto rounded-lg border border-border bg-surface">
                <table className="w-full min-w-[640px] text-sm">
                  <thead className="bg-surface-2 text-left text-xs text-muted">
                    <tr>
                      <th scope="col" className="sticky left-0 bg-surface-2 px-3 py-2">{t("business.requirement")}</th>
                      {cmp.quotes.map((sq) => <th key={sq.id} scope="col" className="px-3 py-2">{sq.supplier}{sq.is_variant ? ` (${t("business.variant")})` : ""}<span className="block font-normal">{sq.currency}{sq.currency !== currency ? ` × ${rate(sq.fx_rate)}` : ""}</span></th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {cmp.cmp.rows.map((row) => (
                      <tr key={row.req.id} className="border-t border-border align-top">
                        <th scope="row" className="sticky left-0 bg-surface px-3 py-2 text-left font-normal">
                          <span className="text-xs text-muted">{row.req.line_no}.</span> {row.req.designation}
                          <span className="block text-xs text-muted">{num(row.req.quantity, 0)} {row.req.unit ?? ""}{row.req.reference ? ` · ${row.req.reference}` : ""}</span>
                        </th>
                        {cmp.quotes.map((sq) => {
                          const c = row.cells[sq.id]!;
                          return (
                            <td key={sq.id} className={cn("px-3 py-2", c.best && "bg-ok/10")}>
                              {c.lines.length === 0 ? <Badge tone="danger">{t("business.flags.missing")}</Badge> : (
                                <>
                                  <p className="font-medium">{num(c.unitRef)} <span className="text-xs font-normal text-muted">/ u</span>{c.best && <span className="ml-1 text-xs text-ok">★ {t("business.best")}</span>}</p>
                                  <p className="text-xs text-muted">{t("business.cellTotal", { total: num(c.netRef) })}</p>
                                  {c.lines.map((l) => {
                                    const m = cmp.matches.find((x) => x.quote_line_id === l.id && x.status !== "rejete");
                                    return (
                                      <p key={l.id} className="mt-1 text-xs">
                                        <span className="text-muted">{l.reference ? `${l.reference} · ` : ""}{l.designation}</span>
                                        {m?.status === "propose" && (
                                          <span className="flex items-center gap-1"><Badge tone="warn">{t(`business.method.${m.method}`)}{m.confidence ? ` ${Math.round(Number(m.confidence) * 100)} %` : ""}</Badge>
                                            {canEdit && <MatchDecision matchId={m.id} />}</span>
                                        )}
                                      </p>
                                    );
                                  })}
                                  {c.flags.filter((f) => f !== "proposed").map((f) => <Badge key={f} tone="warn">{t(`business.flags.${f}`)}</Badge>)}
                                </>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="border-t-2 border-border text-xs">
                    {([
                      ["coverage", (id2: string) => `${cmp.cmp.totals[id2]!.coverage} %`],
                      ["netRef", (id2: string) => num(cmp.cmp.totals[id2]!.netRef)],
                      ["freightRef", (id2: string) => num(cmp.cmp.totals[id2]!.freightRef)],
                      ["customsRef", (id2: string) => num(cmp.cmp.totals[id2]!.customsRef)],
                      ["landedRef", (id2: string) => <strong>{num(cmp.cmp.totals[id2]!.landedRef)}</strong>],
                      ["options", (id2: string) => `${num(cmp.cmp.totals[id2]!.options)} ${cmp.quotes.find((x) => x.id === id2)!.currency}`],
                    ] as const).map(([k, f]) => (
                      <tr key={k} className="border-t border-border">
                        <th scope="row" className="sticky left-0 bg-surface px-3 py-1.5 text-left font-medium">{t(`business.totals.${k}`, { currency })}</th>
                        {cmp.quotes.map((sq) => <td key={sq.id} className="px-3 py-1.5">{f(sq.id)}</td>)}
                      </tr>
                    ))}
                    {(["delivery_weeks", "warranty_months", "training_included", "incoterm", "payment_terms", "after_sales", "conformity", "valid_until"] as const).map((k) => (
                      <tr key={k} className="border-t border-border text-muted">
                        <th scope="row" className="sticky left-0 bg-surface px-3 py-1.5 text-left font-normal">{t(`fields.${k}`)}</th>
                        {cmp.quotes.map((sq) => {
                          const v = sq[k];
                          return <td key={sq.id} className="px-3 py-1.5">{k === "training_included" ? (v ? t("common.yes") : t("common.no"))
                            : k === "conformity" ? t(`enums.conformity.${S(v)}`) : k === "valid_until" ? (v ? <span className={cn(S(v instanceof Date ? v.toISOString().slice(0, 10) : v) < today && "text-danger")}>{d(v)}</span> : "—")
                            : k === "delivery_weeks" ? (v ? rate(v) : "—") : (S(v) || "—")}</td>;
                        })}
                      </tr>
                    ))}
                  </tfoot>
                </table>
              </div>

              {cmp.quotes.some((sq) => (cmp.cmp.unmatched[sq.id] ?? []).length > 0) && (
                <Card>
                  <h2 className="mb-2 text-sm font-semibold">{t("business.unmatched")}</h2>
                  <ul className="divide-y divide-border text-sm">
                    {cmp.quotes.flatMap((sq) => (cmp.cmp.unmatched[sq.id] ?? []).map((l) => (
                      <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                        <span><span className="text-xs text-muted">{sq.supplier} · </span>{l.designation}
                          {!!l.is_option && <Badge tone="info">{t("fields.is_option")}</Badge>}{!!l.is_accessory && <Badge>{t("fields.is_accessory")}</Badge>}
                          <span className="ml-1 text-xs text-muted">{num(l.quantity, 0)} × {num(l.unit_price)} {sq.currency}</span></span>
                        {canEdit && <ManualMatch quoteLineId={l.id} requirements={cmp.reqs.map((r2) => ({ value: r2.id, label: `${r2.line_no}. ${r2.designation}`.slice(0, 80) }))} />}
                      </li>
                    )))}
                  </ul>
                </Card>
              )}

              <div className="space-y-2">
                <h2 className="text-sm font-semibold">{t("business.negotiation")}</h2>
                {cmp.quotes.map((sq) => (
                  <CopyDraft key={sq.id} label={t("business.negotiationFor", { supplier: sq.supplier })}
                    text={negotiationDraft(cmp.cmp, sq, currency, { opportunity: `${S(o.code)} ${S(o.title)}`, consultation: cmp.rfq.lot ?? cmp.rfq.title })} />
                ))}
              </div>
            </>
          )}
        </div>
      ))}

      {tab === "offre" && (() => {
        const versions = q.versions ?? [];
        const v = versions.find((x) => x.id === sp.v) ?? versions[0];
        if (!v) {
          return (
            <EmptyState title={t("business.noProposal")} action={canEdit && <NewVersionButton opportunityId={id} fromVersionId={null} label={t("business.newProposal")} />}>
              {t("business.noProposalHint")}
            </EmptyState>
          );
        }
        const lines = q.plines ?? [];
        const draft = v.status === "brouillon";
        const totals = proposalTotals(lines as never);
        const vctx = { ...oppCtx, version_id: S(v.id) };
        const vcur = S(v.currency);
        return (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <nav className="flex flex-wrap gap-1" aria-label={t("business.versions")}>
                {versions.map((x) => (
                  <Link key={S(x.id)} href={`/business/${id}?tab=offre&v=${S(x.id)}`} aria-current={x.id === v.id ? "page" : undefined}
                    className={cn("inline-flex items-center gap-1 rounded-md border px-3 py-1 text-sm", x.id === v.id ? "border-accent bg-accent/10" : "border-border hover:bg-surface-2")}>
                    v{S(x.version_no)} <StatusBadge kind="proposalStatus" value={S(x.status)} /></Link>
                ))}
              </nav>
              {canEdit && <NewVersionButton opportunityId={id} fromVersionId={S(v.id)} label={t("business.copyVersion", { n: S(v.version_no) })} />}
            </div>
            <Card>
              <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="font-semibold">{S(v.title)} <span className="text-muted">v{S(v.version_no)}</span></h2>
                  <p className="text-xs text-muted">{vcur}{v.validity_date ? ` · ${t("business.validUntil", { date: d(v.validity_date) })}` : ""}
                    {v.validated_at ? ` · ${t("business.validatedBy", { name: S(v.validated_by_name), date: d(v.validated_at) })}` : ""}
                    {v.sent_on ? ` · ${t("business.sentOn", { date: d(v.sent_on) })}` : ""}</p>
                </div>
                <span className="flex flex-wrap items-center gap-2">
                  {canEdit && draft && <EditRecordTrigger kind="proposalVersion" title={t("business.editVersion")} initial={v} context={oppCtx}
                    className="inline-flex h-8 items-center rounded-md border border-border bg-surface px-3 text-sm hover:bg-surface-2">{t("common.edit")}</EditRecordTrigger>}
                  {canEdit && <ProposalStatusButtons versionId={S(v.id)} status={S(v.status)} canValidate={user.role === "admin" || user.role === "direction"} />}
                  {canEdit && draft && <DeleteButton kind="proposalVersion" id={S(v.id)} />}
                </span>
              </div>
              {!draft && <Alert tone="info" className="mb-3">{t("business.frozen")}</Alert>}
              {lines.length === 0 ? <p className="mb-3 text-sm text-muted">{t("business.noCostLine")}</p> : (
                <DataTable rows={lines} rowKey={(l) => S(l.id)} columns={[
                  { key: "n", header: "N°", className: "w-10 text-muted", render: (l) => S(l.line_no) },
                  { key: "cat", header: t("fields.category"), hideOnMobile: true, render: (l) => t(`enums.costCategory.${S(l.category)}`) },
                  { key: "label", header: t("fields.label"), render: (l) => (
                    <>{canEdit && draft ? <EditRecordTrigger kind="proposalLine" title={t("business.editCostLine")} initial={l} context={vctx}>{S(l.label)}</EditRecordTrigger> : S(l.label)}
                      {!!l.document_id && <a href={`/api/documents/${S(l.document_id)}`} className="block text-xs text-accent hover:underline">{t("business.sourceQuote", { row: S(l.source_row) })}</a>}</>) },
                  { key: "q", header: t("fields.quantity"), className: "text-right", render: (l) => num(l.quantity, 0) },
                  { key: "uc", header: t("fields.unit_cost"), className: "text-right whitespace-nowrap", hideOnMobile: true,
                    render: (l) => <>{num(l.unit_cost)} {S(l.cost_currency)}{S(l.cost_currency) !== vcur && <span className="block text-xs text-muted">× {rate(l.fx_rate)}</span>}</> },
                  { key: "cost", header: t("business.cost", { currency: vcur }), className: "text-right", render: (l) => num(costLineAmounts(l as never).cost) },
                  { key: "m", header: t("fields.margin_pct"), className: "text-right", hideOnMobile: true, render: (l) => `${num(l.margin_pct, 1)} %` },
                  { key: "sale", header: t("business.sale", { currency: vcur }), className: "text-right font-medium", render: (l) => num(costLineAmounts(l as never).sale) },
                  ...(canEdit && draft ? [{ key: "del", header: "", className: "w-10", render: (l: R) => <DeleteButton kind="proposalLine" id={S(l.id)} /> }] : []),
                ]} />
              )}
              <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                {[
                  [t("business.totalCost"), cur(draft ? totals.cost : v.total_cost, vcur)],
                  [t("business.totalSale"), cur(draft ? totals.sale : v.total_sale, vcur)],
                  [t("business.margin"), cur(totals.margin, vcur)],
                  [t("business.marginRate"), totals.marginRate === null ? "—" : `${totals.marginRate} %`],
                ].map(([k, val]) => <div key={k} className="rounded border border-border p-2"><dt className="text-xs text-muted">{k}</dt><dd className="font-semibold">{val}</dd></div>)}
              </dl>
              {draft && canEdit && (
                <div className="mt-4 flex flex-wrap items-end justify-between gap-3 border-t border-border pt-3">
                  <AddQuoteToProposal versionId={S(v.id)} quotes={(q.quoteOptions ?? []) as { value: string; label: string }[]} />
                  <CreateRecordButton kind="proposalLine" title={t("business.newCostLine")} label={t("business.newCostLine")} size="sm" variant="outline"
                    context={vctx} defaults={{ cost_currency: vcur }} />
                </div>
              )}
            </Card>
          </div>
        );
      })()}
    </>
  );
}

function OPEN(s: OppStage) {
  return !["gagne", "perdu", "abandonne"].includes(s);
}
