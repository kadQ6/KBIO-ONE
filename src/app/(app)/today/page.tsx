import Link from "next/link";
import { currencyRef } from "@/lib/queries/currency-ref";
import { Suspense } from "react";
import { getFormatter, getTimeZone, getTranslations } from "next-intl/server";
import { CreateRecordButton } from "@/components/records/record-panel";
import { RiskBadge, StatusBadge } from "@/components/status-badges";
import { Badge, Card, PageHeader, Skeleton } from "@/components/ui/feedback";
import { ViewTabs } from "@/components/ui/view-tabs";
import { AgendaCard } from "@/components/agenda/agenda-card";
import { Chip, FocusItem, HealthTile, Legend, MiniBars, Panel, Ring, Segments, StatTile, type FocusKind } from "@/components/today/dashboard";
import { can } from "@/lib/auth/permissions";
import { requireUser, dbAsCurrentUser } from "@/lib/auth/session";
import {
  addDays, agingBucket, daysBetween, lastMonths, mainCurrency, monthBounds, prioritize, projectHealth, trendPct, weekStart, type Health,
} from "@/lib/domain/today";
import { OPEN_STAGES } from "@/lib/domain/business";
import { VAT_RECOVERY_LATE_MONTHS } from "@/lib/domain/finance";
import { loadFavorites } from "@/lib/queries/favorites";
import { aiStatus } from "@/lib/ai/client";
import { loadOptions } from "@/lib/queries/options";
import { CompleteActionButton, TodayActionControls } from "./today-client";
import { NextDays, calendarWindow, loadDayItems } from "./next-days";
import { titled } from "@/i18n/metadata";
import { loadBackupAlert } from "@/lib/backup-status";

export const generateMetadata = titled("today");
export const dynamic = "force-dynamic";
type R = Record<string, unknown>;

function Section({ id, title, count, children }: { id?: string; title: string; count?: number; children: React.ReactNode }) {
  return (
    <Card className="scroll-mt-20" {...(id ? { id } : {})}>
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-fg">{title}{count !== undefined && <Badge>{count}</Badge>}</h2>
      {children}
    </Card>
  );
}

/** Projets évalués par « Santé des projets » (au-delà : mention à l'écran). */
const WATCH_MAX = 2000;

export default async function TodayPage({ searchParams }: { searchParams: Promise<{ newAction?: string; vue?: string; cal?: string; jour?: string }> }) {
  const ccyRef = await currencyRef(null);
  const user = await requireUser();
  const sp = await searchParams;
  const view = sp.vue === "tout" ? "tout" : "tableau";
  const t = await getTranslations();
  const fmt = await getFormatter();
  const now = new Date();
  const timeZone = await getTimeZone();
  // Date du jour dans le fuseau de l'utilisateur (et non en UTC)
  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const d = (v: unknown) => fmt.dateTime(new Date(String(v)), { dateStyle: "medium" });
  const ws = weekStart(today);
  const mb = monthBounds(today);
  const months = lastMonths(today, 6);
  const financeView = can(user.role, "finance.view");
  const businessView = can(user.role, "business.view");
  const showFinance = can(user.role, "finance.project");
  const cal = calendarWindow(today, sp.cal, sp.jour);

  const data = await dbAsCurrentUser(async (tx) => {
    const [actions, milestones, risks, reservations, watch, options] = await Promise.all([
      tx`SELECT a.id, a.title, a.status, a.priority, a.due_date::text, a.project_id, a.version, a.owner_id, a.description, a.blocked_reason, a.external_url, a.source_activity_id,
               p.code AS project_code
         FROM actions a LEFT JOIN projects p ON p.id = a.project_id
         WHERE a.owner_id = ${user.userId} AND a.status IN ('a_faire','en_cours','bloquee') LIMIT 300`,
      // CTE matérialisées : filtrer d'abord, puis joindre les projets (évite d'évaluer le contrôle RLS pour chaque couple ligne × projet)
      tx`WITH m AS MATERIALIZED (SELECT id, title, due_date, status, project_id FROM milestones
           WHERE status NOT IN ('atteint','annule') AND due_date <= current_date + 14)
         SELECT m.id, m.title, m.due_date::text, m.status, p.id AS project_id, p.code,
           (count(*) FILTER (WHERE m.due_date < current_date) OVER ())::int AS late_total
         FROM m JOIN projects p ON p.id = m.project_id
         WHERE p.status IN ('preparation','actif','suspendu') AND p.archived_at IS NULL ORDER BY m.due_date LIMIT 30`,
      tx`WITH r AS MATERIALIZED (SELECT id, title, criticity, mitigation, created_at, project_id FROM risks WHERE status <> 'clos' AND criticity >= 15)
         SELECT r.id, r.title, r.criticity, r.mitigation, p.id AS project_id, p.code, (count(*) OVER ())::int AS total FROM r JOIN projects p ON p.id = r.project_id
         WHERE p.status NOT IN ('cloture_final','annule') AND p.archived_at IS NULL ORDER BY r.criticity DESC, r.created_at DESC LIMIT 10`,
      tx`WITH r AS MATERIALIZED (SELECT id, title, created_at, project_id FROM reservations WHERE status <> 'levee' AND is_blocking)
         SELECT r.id, r.title, r.created_at, p.id AS project_id, p.code, (count(*) OVER ())::int AS total FROM r JOIN projects p ON p.id = r.project_id
         WHERE p.archived_at IS NULL ORDER BY r.created_at LIMIT 10`,
      tx`SELECT p.id, p.code, p.title, p.status,
           (SELECT count(*)::int FROM milestones m WHERE m.project_id = p.id AND m.status NOT IN ('atteint','annule') AND m.due_date < current_date) AS late_ms,
           (SELECT count(*)::int FROM reservations r WHERE r.project_id = p.id AND r.status <> 'levee' AND r.is_blocking) AS blocking,
           (SELECT count(*)::int FROM risks r WHERE r.project_id = p.id AND r.status <> 'clos' AND r.criticity >= 15) AS crit_risks,
           nm.title AS next_ms_title, nm.due_date::text AS next_ms_due
         FROM projects p
         LEFT JOIN LATERAL (SELECT m.title, m.due_date FROM milestones m WHERE m.project_id = p.id AND m.status NOT IN ('atteint','annule')
           ORDER BY m.due_date NULLS LAST LIMIT 1) nm ON true
         WHERE p.status IN ('actif','suspendu','preparation') AND p.archived_at IS NULL ORDER BY p.code LIMIT ${WATCH_MAX + 1}`,
      loadOptions(tx, ["users", "projects"]),
    ]);
    // Ma semaine : actions faites depuis lundi (et la semaine précédente) ; ouvertes à échéance d'ici dimanche
    const [week] = await tx`SELECT
        (SELECT count(*)::int FROM actions WHERE owner_id = ${user.userId} AND status = 'faite' AND completed_at >= ${ws}::date) AS done,
        (SELECT count(*)::int FROM actions WHERE owner_id = ${user.userId} AND status = 'faite'
           AND completed_at >= ${addDays(ws, -7)}::date AND completed_at < ${ws}::date) AS done_prev,
        (SELECT count(*)::int FROM actions WHERE owner_id = ${user.userId} AND status IN ('a_faire','en_cours','bloquee')
           AND due_date <= ${addDays(ws, 6)}::date) AS open_due`;
    const overdueAll = showFinance ? await tx`SELECT i.id, i.number, i.currency, i.due_date::text, p.id AS project_id, p.code, o.name AS org,
        (current_date - i.due_date)::int AS days_late,
        (i.amount_ttc - coalesce((SELECT sum(amount) FROM payment_allocations WHERE invoice_id = i.id), 0)
          - coalesce((SELECT sum(amount_ttc) FROM invoices c WHERE c.credited_invoice_id = i.id AND c.status = 'validee'), 0))::text AS open
      FROM invoices i JOIN projects p ON p.id = i.project_id JOIN organizations o ON o.id = i.org_id
      WHERE i.direction = 'client' AND i.kind = 'facture' AND i.status = 'validee' AND i.due_date < current_date ORDER BY i.due_date LIMIT 500` : [];
    // TVA récupérable en retard (décision V1 : 1 mois après la date de facture)
    const vatLate = financeView ? await tx`SELECT i.currency, sum(i.tax_amount)::text AS amount, count(*)::int AS n
      FROM (WITH m AS MATERIALIZED (SELECT * FROM vat_items) SELECT * FROM m) i WHERE i.status IN ('a_recuperer','declaree')
        AND (i.doc_date + make_interval(months => ${VAT_RECOVERY_LATE_MONTHS}))::date < current_date
      GROUP BY i.currency ORDER BY i.currency` : [];
    // Encaissements : 6 derniers mois par devise, et mois précédent jusqu'au même jour (comparaison à date)
    const cash = financeView ? await tx`SELECT to_char(paid_on, 'YYYY-MM') AS month, currency, sum(amount)::text AS amount,
        sum(amount) FILTER (WHERE paid_on <= ${mb.prevSameDay}::date)::text AS to_same_day
      FROM payments WHERE direction = 'encaissement' AND paid_on >= ${mb.sixStart}::date AND paid_on <= ${today}::date
      GROUP BY 1, 2` : [];
    const favorites = await loadFavorites(tx);
    // Frise de 14 jours : période choisie (navigation), hors agenda (chargé à part)
    const dayItems = await loadDayItems(tx, cal.from, cal.to, { business: businessView, bio: can(user.role, "biomedical.view"), businessLabel: (k) => t(`today.businessKind.${k}`) });
    // Échéances commerciales (14 jours, retards inclus) : remise d'offre, prochaine action, réponse fournisseur attendue
    const bizDue = businessView ? await tx`
      SELECT id, kind, title, due::text AS due, opp_id FROM (
        SELECT o.id, 'deadline' AS kind, o.title, o.deadline AS due, o.id AS opp_id FROM opportunities o
          WHERE o.archived_at IS NULL AND o.stage NOT IN ('gagne','perdu','abandonne') AND o.deadline <= current_date + 14
        UNION ALL
        SELECT o.id, 'next_action', coalesce(o.next_action, o.title), o.next_action_date, o.id FROM opportunities o
          WHERE o.archived_at IS NULL AND o.stage NOT IN ('gagne','perdu','abandonne') AND o.next_action_date <= current_date + 14
        UNION ALL
        SELECT r.id, 'rfq', r.title, r.due_date, r.opportunity_id FROM rfqs r
          WHERE r.status = 'envoyee' AND r.due_date <= current_date + 14
      ) x ORDER BY due, title LIMIT 30` : [];
    const goNoGo = businessView ? await tx`SELECT o.id, o.title, o.deadline::text, (count(*) OVER ())::int AS total FROM opportunities o
      WHERE o.archived_at IS NULL AND o.stage = 'go_nogo' AND o.go_decision IS NULL ORDER BY o.deadline NULLS LAST LIMIT 10` : [];
    // Pipeline pondéré : montant estimé × probabilité (probabilité absente = 0), par étape et devise
    const pipeline = businessView ? await tx`SELECT stage::text AS stage, currency, count(*)::int AS n,
        sum(coalesce(estimated_amount, 0) * coalesce(probability, 0) / 100.0)::text AS weighted,
        count(*) FILTER (WHERE created_at >= ${mb.monthStart}::date)::int AS new_n,
        count(*) FILTER (WHERE probability IS NULL)::int AS no_prob
      FROM opportunities WHERE archived_at IS NULL AND stage::text IN ${tx(OPEN_STAGES as string[])} GROUP BY 1, 2` : [];
    const toApprove = can(user.role, "purchases.approve") ? await tx`SELECT po.id, po.reference, po.project_id, p.code, o.name AS supplier, (count(*) OVER ())::int AS total FROM purchase_orders po
      JOIN projects p ON p.id = po.project_id JOIN organizations o ON o.id = po.supplier_org_id WHERE po.status = 'demande' AND p.archived_at IS NULL ORDER BY po.created_at LIMIT 10` : [];
    const bio = can(user.role, "biomedical.view");
    const plansDue = bio ? await tx`SELECT mp.id, mp.label, mp.next_due_on::text, e.id AS equipment_id, e.code FROM maintenance_plans mp JOIN equipment e ON e.id = mp.equipment_id
      WHERE mp.active AND mp.next_due_on <= current_date + 13 AND e.archived_at IS NULL ORDER BY mp.next_due_on LIMIT 30` : [];
    const toValidate = can(user.role, "biomedical.validate") ? await tx`SELECT i.id, i.code, i.title FROM interventions i
      WHERE i.status = 'terminee' AND app.project_manage_ok(i.tenant_id, i.project_id) ORDER BY i.updated_at LIMIT 10` : [];
    // Autorisations d'exploitation suspendues par une réserve bloquante (à traiter par une personne habilitée)
    const suspended = bio ? await tx`SELECT i.id, i.code, i.title, i.suspended_at, r.title AS reason FROM interventions i
      LEFT JOIN reservations r ON r.id = i.suspended_reservation_id WHERE i.authorization_status = 'suspendue' ORDER BY i.suspended_at DESC LIMIT 10` : [];
    // Audit 2026-12 (0057) : équipements critiques dont la réserve est levée, en attente de réautorisation humaine
    const held = bio ? await tx`SELECT e.id, e.code, e.designation FROM equipment e
      WHERE e.clinical_hold_reservation_id IS NOT NULL AND e.archived_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM reservations r WHERE r.equipment_id = e.id AND r.is_blocking AND r.status <> 'levee')
      ORDER BY e.clinical_hold_at DESC LIMIT 10` : [];
    const inbox = can(user.role, "inbox.use") ? (await tx`SELECT
        (SELECT count(*)::int FROM inbox_items WHERE owner_id = ${user.userId} AND status = 'a_traiter') AS todo,
        (SELECT status FROM connections WHERE provider = 'mail' AND user_id = ${user.userId}) AS conn_status,
        (SELECT last_error FROM connections WHERE provider = 'mail' AND user_id = ${user.userId}
           AND last_error_at > coalesce(last_success_at, '-infinity')) AS conn_error`)[0] : null;
    const openOverdue = overdueAll.filter((x) => Number(x.open) > 0);
    return {
      ai: (await aiStatus(tx)).ok, inbox, toValidate, suspended, held, actions, milestones, risks, reservations, watch, options, favorites, dayItems, goNoGo, vatLate, toApprove,
      plansDue: plansDue.filter((m) => String(m.next_due_on) < today), plansSoon: plansDue.filter((m) => String(m.next_due_on) >= today),
      overdue: openOverdue.slice(0, 10), overdueAll: openOverdue, week, cash, pipeline,
      bizDue: bizDue.filter((b) => String(b.due) <= addDays(today, 14)).slice(0, 10), bizAll: bizDue,
    };
  });

  const priorities = prioritize(data.actions as unknown as (R & { status: string; priority: number; due_date: string | null })[], today);
  type WatchRow = { id: string; code: string; title: string; status: string; late_ms: number; blocking: number; crit_risks: number; next_ms_title: string | null; next_ms_due: string | null };
  // Santé des projets : jusqu'à WATCH_MAX projets évalués (au-delà : signalé, jamais coupé en silence)
  const watchTruncated = data.watch.length > WATCH_MAX;
  const portfolio = (data.watch.slice(0, WATCH_MAX) as unknown as WatchRow[]).map((p) => {
    const reasons: string[] = [];
    if (p.status === "suspendu") reasons.push(t("projectStatus.suspendu"));
    if (Number(p.blocking) > 0) reasons.push(t("today.reason.projectBlocking", { count: Number(p.blocking) }));
    if (Number(p.late_ms) > 0) reasons.push(t("today.reason.projectOverdue", { count: Number(p.late_ms) }));
    if (Number(p.crit_risks) > 0) reasons.push(t("today.reason.projectRisk", { count: Number(p.crit_risks) }));
    const health = projectHealth({ status: p.status, blocking: Number(p.blocking), late_ms: Number(p.late_ms), crit_risks: Number(p.crit_risks) });
    return { ...p, reasons, health };
  });
  const rank: Record<Health, number> = { critique: 0, vigilance: 1, ok: 2 };
  portfolio.sort((a, b) => rank[a.health] - rank[b.health] || a.code.localeCompare(b.code));

  // Décisions attendues : tout ce qui attend un arbitrage ou une validation de l'utilisateur
  const decisions = [
    ...data.toApprove.map((po) => ({ key: `po-${po.id}`, kind: "po", href: `/purchases/orders/${po.id}`, code: String(po.code), label: `${po.reference} · ${po.supplier}` })),
    ...data.goNoGo.map((o) => ({ key: `go-${o.id}`, kind: "gonogo", href: `/business/opportunities/${o.id}`, code: "", label: String(o.title) })),
    ...data.suspended.map((i) => ({ key: `au-${i.id}`, kind: "authorization", href: `/biomedical/interventions/${i.id}`, code: String(i.code), label: String(i.title) })),
    ...data.held.map((e) => ({ key: `ra-${e.id}`, kind: "authorization", href: `/biomedical/equipment/${e.id}#cycle-de-vie`, code: String(e.code), label: String(e.designation) })),
    ...data.toValidate.map((i) => ({ key: `iv-${i.id}`, kind: "intervention", href: `/biomedical/interventions/${i.id}`, code: String(i.code), label: String(i.title) })),
  ];
  const when = (iso: string) => {
    const diff = daysBetween(today, iso);
    return diff < 0 ? t("today.reason.msOverdue", { days: -diff }) : diff === 0 ? t("common.today") : t("common.inDays", { days: diff });
  };
  const money = (amount: number, currency: string) => fmt.number(amount, { style: "currency", currency, maximumFractionDigits: 0 });
  const compact = (amount: number, currency: string) => fmt.number(amount, { style: "currency", currency, notation: "compact", maximumFractionDigits: 1 });
  const lateMilestones = data.milestones.filter((m) => daysBetween(today, String(m.due_date)) < 0);
  // Totaux exacts (les listes sont limitées à l'affichage ; les compteurs ne le sont pas)
  const total = (rows: readonly Record<string, unknown>[], k = "total") => Number(rows[0]?.[k] ?? 0);
  const totals = { reservations: total(data.reservations), risks: total(data.risks), lateMilestones: total(data.milestones, "late_total"),
    toApprove: total(data.toApprove), goNoGo: total(data.goNoGo) };
  const moreAlerts: { key: string; kind: string; href: string; label: string; tone: "neutral" }[] = [
    totals.reservations > data.reservations.length ? { key: "more-r", kind: "reservation", href: "/projects?view=risques", label: t("today.more", { n: totals.reservations - data.reservations.length }), tone: "neutral" as const } : null,
    totals.risks > data.risks.length ? { key: "more-k", kind: "risk", href: "/projects?view=risques", label: t("today.more", { n: totals.risks - data.risks.length }), tone: "neutral" as const } : null,
    totals.lateMilestones > lateMilestones.length ? { key: "more-m", kind: "milestone", href: "/projects/planning", label: t("today.more", { n: totals.lateMilestones - lateMilestones.length }), tone: "neutral" as const } : null,
    totals.toApprove > data.toApprove.length ? { key: "more-po", kind: "po", href: "/purchases?view=commandes&status=demande", label: t("today.more", { n: totals.toApprove - data.toApprove.length }), tone: "neutral" as const } : null,
    totals.goNoGo > data.goNoGo.length ? { key: "more-go", kind: "business", href: "/business?view=pipeline&layout=list&stage=go_nogo", label: t("today.more", { n: totals.goNoGo - data.goNoGo.length }), tone: "neutral" as const } : null,
  ].filter((x): x is NonNullable<typeof x> => x !== null);

  // Alertes : une seule liste, triée par gravité (réserves bloquantes, risques critiques, jalons dépassés, créances, TVA, commercial, maintenance, messagerie)
  type AlertRow = { key: string; kind: string; href: string; code?: string; label: string; detail?: string; tone: "danger" | "warn" | "neutral"; risk?: number };
  // Sauvegarde serveur (lot D) : échec, copie hors serveur en échec, trop ancienne ou état absent — administrateurs seulement
  const backup = user.role === "admin" ? await loadBackupAlert(now) : null;
  const alerts: AlertRow[] = [
    ...(backup ? [{ key: "backup", kind: "backup", href: "/settings", label: t(`today.backup.${backup.alert}`),
      tone: "danger" as const, detail: backup.status ? d(backup.status.at) : undefined }] : []),
    ...data.reservations.map((r) => ({ key: `r-${r.id}`, kind: "reservation", href: `/projects/${r.project_id}?tab=risques`, code: String(r.code), label: String(r.title), tone: "danger" as const,
      detail: t("common.since", { days: Math.max(0, daysBetween(new Date(String(r.created_at)).toISOString().slice(0, 10), today)) }) })),
    ...data.risks.map((r) => ({ key: `k-${r.id}`, kind: "risk", href: `/projects/${r.project_id}?tab=risques`, code: String(r.code), label: String(r.title), tone: "danger" as const, risk: Number(r.criticity) })),
    ...lateMilestones.map((m) => ({ key: `m-${m.id}`, kind: "milestone", href: `/projects/${m.project_id}?tab=planning`,
      code: String(m.code), label: String(m.title), tone: "danger" as const, detail: `${d(m.due_date)} · ${when(String(m.due_date))}` })),
    ...data.overdue.map((i) => ({ key: `i-${i.id}`, kind: "receivable", href: `/projects/${i.project_id}?tab=finances`, code: String(i.code), label: `${i.number} · ${i.org}`, tone: "danger" as const,
      detail: `${fmt.number(Number(i.open), { style: "currency", currency: String(i.currency) })} · ${t("finance.receivables.daysLate", { n: daysBetween(String(i.due_date), today) })}` })),
    ...data.vatLate.map((v) => ({ key: `v-${v.currency}`, kind: "vat", href: "/finance?view=tva", label: t("finance.vat.lateLine", { count: Number(v.n) }), tone: "warn" as const,
      detail: fmt.number(Number(v.amount), { style: "currency", currency: String(v.currency) }) })),
    ...data.bizDue.map((b) => ({ key: `b-${b.kind}-${b.id}`, kind: "business", href: `/business/opportunities/${b.opp_id}`, label: String(b.title),
      tone: daysBetween(today, String(b.due)) < 0 ? "danger" as const : "neutral" as const, detail: `${t(`today.businessKind.${b.kind}`)} · ${d(b.due)} · ${when(String(b.due))}` })),
    ...data.plansDue.map((m) => ({ key: `p-${m.id}`, kind: "maintenance", href: `/biomedical/equipment/${m.equipment_id}`, code: String(m.code), label: String(m.label), tone: "warn" as const, detail: d(m.next_due_on) })),
    ...(data.inbox && Number(data.inbox.todo) > 0 ? [{ key: "inbox", kind: "inbox", href: "/inbox", label: t("today.inboxTodo", { n: Number(data.inbox.todo) }), tone: "neutral" as const }] : []),
    ...(data.inbox?.conn_error ? [{ key: "mail", kind: "inbox", href: "/inbox/connection", label: t("today.mailError"), tone: "danger" as const }] : []),
    ...moreAlerts,
  ];

  const header = (description: React.ReactNode) => (
    <PageHeader title={t("today.greeting", { name: user.fullName.split(" ")[0] ?? "" })} description={description}
      actions={<div className="flex flex-wrap gap-2">
        {data.ai && <Link href="/assistant" className="inline-flex h-9 items-center rounded-md border border-border bg-surface px-4 text-sm font-medium hover:bg-surface-2">{t("ai.assistant.briefing")}</Link>}
        <CreateRecordButton kind="action" title={t("projects.newAction")} label={t("projects.newAction")} options={data.options}
          context={{ owner_id: user.userId }} defaultOpen={sp.newAction === "1"} /></div>} />
  );
  const tabs = <ViewTabs label={t("today.title")} current={view} tabs={[
    { key: "tableau", href: "/today", label: t("today.dash.tabDashboard") },
    { key: "tout", href: "/today?vue=tout", label: t("today.dash.tabDetail") },
  ]} />;
  const freshness = t("common.freshness", { date: fmt.dateTime(now, { dateStyle: "full", timeStyle: "short" }) });

  if (view === "tout") {
    return (
      <div className="mx-auto max-w-7xl">
        {header(freshness)}
        {tabs}
        <div className="mb-4 grid gap-4 lg:grid-cols-2">
          <Section id="decisions" title={t("today.decisions")} count={decisions.length}>
            {decisions.length === 0 ? <p className="text-sm text-muted">{t("today.decisionsEmpty")}</p> : (
              <ul className="space-y-2.5 text-sm">
                {decisions.map((x) => (
                  <li key={x.key} className="flex items-start justify-between gap-2">
                    <Link href={x.href} className="text-fg hover:underline">{x.code ? <span className="font-mono text-xs text-muted">{x.code} </span> : null}{x.label}</Link>
                    <Badge tone={x.kind === "authorization" ? "danger" : "warn"}>{t(`today.decisionKind.${x.kind}`)}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section id="alertes" title={t("today.alerts")} count={alerts.length}>
            {alerts.length === 0 ? <p className="text-sm text-muted">{t("today.alertsEmpty")}</p> : (
              <ul className="space-y-2.5 text-sm">
                {alerts.map((x) => (
                  <li key={x.key} className="flex items-start justify-between gap-2">
                    <span className="min-w-0">
                      <Link href={x.href} className="text-fg hover:underline">{x.code ? <span className="font-mono text-xs text-muted">{x.code} </span> : null}{x.label}</Link>
                      {x.detail ? <span className={`block text-xs ${x.tone === "danger" ? "text-danger" : "text-muted"}`}>{x.detail}</span> : null}
                    </span>
                    {x.risk !== undefined ? <RiskBadge criticity={x.risk} /> : <Badge tone={x.tone}>{t(`today.alertKind.${x.kind}`)}</Badge>}
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>

        <div className="grid gap-4 xl:grid-cols-3">
          <div className="xl:col-span-2">
            <Section id="actions" title={t("today.priorities")} count={priorities.length}>
              {priorities.length === 0 ? <p className="text-sm text-muted">{t("today.prioritiesEmpty")}</p> : (
                <ul className="divide-y divide-border">
                  {priorities.map((a) => (
                    <li key={String(a.id)} className="flex flex-wrap items-start justify-between gap-2 py-3 first:pt-0 last:pb-0">
                      <div className="min-w-0">
                        <p className="font-medium text-fg">{String(a.title)}</p>
                        <p className="mt-1 flex flex-wrap items-center gap-1 text-xs text-muted">
                          {a.reasons.map((r) => (
                            <Badge key={r.key} tone={r.key === "overdue" || r.key === "blocked" ? "danger" : r.key === "critical" || r.key === "dueToday" ? "warn" : "neutral"}>
                              {t(`today.reason.${r.key}`, { days: r.days ?? 0 })}
                            </Badge>
                          ))}
                          {a.project_code ? <Link href={`/projects/${a.project_id}?tab=actions`} className="font-mono hover:underline">{String(a.project_code)}</Link> : null}
                          {a.due_date ? <span>· {d(a.due_date)}</span> : null}
                        </p>
                      </div>
                      <TodayActionControls action={a as R} options={data.options} />
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </div>

          <div className="space-y-4">
            <Suspense fallback={<Card><Skeleton className="h-24 w-full" /></Card>}>
              <AgendaCard userId={user.userId} tenantId={user.tenantId} />
            </Suspense>

            <Section id="portefeuille" title={t("today.portfolio")} count={portfolio.length}>
              {watchTruncated && <p role="status" className="mb-2 text-xs text-warn">{t("today.watchTruncated", { n: WATCH_MAX })}</p>}
              {portfolio.length === 0 ? <p className="text-sm text-muted">{t("today.portfolioEmpty")}</p> : (
                <ul className="divide-y divide-border text-sm">
                  {portfolio.map((p) => (
                    <li key={p.id} className="py-3 first:pt-0 last:pb-0">
                      <Link href={`/projects/${p.id}`} className="flex items-center gap-2 font-medium text-fg hover:underline">
                        <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${HEALTH_DOT[p.health]}`} aria-hidden />
                        <span className="font-mono text-xs text-muted">{p.code}</span>
                        <span className="truncate">{p.title}</span>
                      </Link>
                      <p className="mt-1 pl-[18px] text-xs text-muted">
                        {t("today.nextMilestone")} : {p.next_ms_title
                          ? <>{p.next_ms_title}{p.next_ms_due ? <> · <span className={daysBetween(today, p.next_ms_due) < 0 ? "text-danger" : ""}>{d(p.next_ms_due)} ({when(p.next_ms_due)})</span></> : null}</>
                          : t("today.noMilestone")}
                      </p>
                      {p.reasons.length > 0 && <p className="mt-1 pl-[18px] text-xs text-warn">{p.reasons.join(" · ")}</p>}
                      <div className="mt-1 flex flex-wrap gap-1 pl-[18px]">
                        <StatusBadge kind="projectStatus" value={p.status} />
                        <Badge tone={HEALTH_TONE[p.health]}>{t(`today.health.${p.health}`)}</Badge>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            {data.favorites.length > 0 && (
              <Section title={t("favorites.title")} count={data.favorites.length}>
                <ul className="space-y-1.5 text-sm">
                  {data.favorites.map((f) => (
                    <li key={`${f.kind}-${f.id}`}><Link href={f.href} className="text-fg hover:underline">
                      {f.code ? <span className="font-mono text-xs text-muted">{f.code} </span> : null}{f.title}</Link>
                      <span className="ml-1 text-xs text-muted">· {t(`favorites.kind.${f.kind}`)}</span></li>
                  ))}
                </ul>
              </Section>
            )}
          </div>
        </div>
      </div>
    );
  }

  // ------------------------------------------------------------------ Tableau de bord
  // Mes priorités : candidats classés par gravité ; 3 affichés, le reste en compteurs vers « Tout le détail »
  type Focus = { key: string; kind: FocusKind; title: string; sub?: string; href: string; cta: string; actionId?: string };
  const isLate = (a: { reasons: { key: string }[] }) => a.reasons.some((r) => r.key === "overdue");
  const isSoon = (a: { reasons: { key: string }[] }) => a.reasons.some((r) => r.key === "dueToday" || r.key === "dueSoon" || r.key === "blocked");
  const actionFocus = (a: (typeof priorities)[number]): Focus => ({
    key: `a-${a.id}`, kind: "action", title: String(a.title), href: a.project_id ? `/projects/${a.project_id}?tab=actions` : "/today?vue=tout#actions", cta: t("common.done"),
    actionId: String(a.id), sub: [a.project_code ? String(a.project_code) : null, ...a.reasons.map((r) => t(`today.reason.${r.key}`, { days: r.days ?? 0 }))].filter(Boolean).join(" · "),
  });
  const candidates: Focus[] = [
    ...data.reservations.map((r) => ({ key: `r-${r.id}`, kind: "reservation" as const, title: String(r.title), href: `/projects/${r.project_id}?tab=risques`, cta: t("today.dash.cta.handle"),
      sub: `${r.code} · ${t("today.alertKind.reservation")}` })),
    ...data.suspended.map((i) => ({ key: `au-${i.id}`, kind: "authorization" as const, title: String(i.title), href: `/biomedical/interventions/${i.id}`, cta: t("today.dash.cta.handle"),
      sub: `${i.code} · ${t("today.decisionKind.authorization")}` })),
    ...data.held.map((e) => ({ key: `ra-${e.id}`, kind: "authorization" as const, title: String(e.designation), href: `/biomedical/equipment/${e.id}#cycle-de-vie`, cta: t("today.dash.cta.handle"),
      sub: `${e.code} · ${t("today.decisionKind.authorization")}` })),
    ...priorities.filter(isLate).map(actionFocus),
    ...lateMilestones.map((m) => ({ key: `m-${m.id}`, kind: "milestone" as const, title: String(m.title), href: `/projects/${m.project_id}?tab=planning`, cta: t("common.open"),
      sub: `${m.code} · ${when(String(m.due_date))}` })),
    ...data.risks.map((r) => ({ key: `k-${r.id}`, kind: "risk" as const, title: String(r.title), href: `/projects/${r.project_id}?tab=risques`, cta: t("today.dash.cta.handle"),
      sub: `${r.code} · ${t("today.alertKind.risk")} (${r.criticity})` })),
    ...data.toApprove.map((po) => ({ key: `po-${po.id}`, kind: "po" as const, title: `${po.reference} · ${po.supplier}`, href: `/purchases/orders/${po.id}`, cta: t("today.dash.cta.approve"),
      sub: `${po.code} · ${t("today.decisionKind.po")}` })),
    ...data.goNoGo.map((o) => ({ key: `go-${o.id}`, kind: "gonogo" as const, title: String(o.title), href: `/business/opportunities/${o.id}`, cta: t("today.dash.cta.decide"),
      sub: t("today.decisionKind.gonogo") })),
    ...data.toValidate.map((i) => ({ key: `iv-${i.id}`, kind: "intervention" as const, title: String(i.title), href: `/biomedical/interventions/${i.id}`, cta: t("today.dash.cta.validate"),
      sub: `${i.code} · ${t("today.decisionKind.intervention")}` })),
    ...data.overdue.map((i) => ({ key: `i-${i.id}`, kind: "receivable" as const, title: `${i.number} · ${i.org}`, href: `/projects/${i.project_id}?tab=finances`, cta: t("today.dash.cta.remind"),
      sub: `${money(Number(i.open), String(i.currency))} · ${t("finance.receivables.daysLate", { n: Number(i.days_late) })}` })),
    ...priorities.filter((a) => !isLate(a) && isSoon(a)).map(actionFocus),
    ...data.bizDue.filter((b) => daysBetween(today, String(b.due)) <= 3).map((b) => ({ key: `b-${b.kind}-${b.id}`, kind: "business" as const, title: String(b.title),
      href: `/business/opportunities/${b.opp_id}`, cta: t("common.open"), sub: `${t(`today.businessKind.${b.kind}`)} · ${when(String(b.due))}` })),
    ...data.vatLate.map((v) => ({ key: `v-${v.currency}`, kind: "vat" as const, title: t("finance.vat.lateLine", { count: Number(v.n) }), href: "/finance?view=tva", cta: t("common.open"),
      sub: money(Number(v.amount), String(v.currency)) })),
    ...data.plansDue.map((m) => ({ key: `p-${m.id}`, kind: "maintenance" as const, title: String(m.label), href: `/biomedical/equipment/${m.equipment_id}`, cta: t("common.open"),
      sub: `${m.code} · ${d(m.next_due_on)}` })),
  ];
  const focus = candidates.slice(0, 3);
  const lateActions = priorities.filter(isLate).length;
  const urgent = totals.reservations + data.suspended.length + data.held.length + lateActions + Math.max(totals.lateMilestones, lateMilestones.length)
    + decisions.length - data.toApprove.length - data.goNoGo.length + totals.toApprove + totals.goNoGo;
  const summary = candidates.length === 0 ? t("today.dash.summaryNone")
    : t("today.dash.summary", { n: candidates.length, urgent });

  // Ma semaine
  const done = Number(data.week?.done ?? 0), donePrev = Number(data.week?.done_prev ?? 0), planned = done + Number(data.week?.open_due ?? 0);
  const weekDiff = done - donePrev;

  // Encaissements : devise principale ; jamais d'addition entre devises
  const cashRows = data.cash.map((c) => ({ month: String(c.month), currency: String(c.currency), amount: Number(c.amount), toSameDay: Number(c.to_same_day ?? 0) }));
  const curMonth = months[months.length - 1]!, prevMonth = months[months.length - 2]!;
  const cashMain = mainCurrency(cashRows.map((c) => ({ currency: c.currency, amount: c.amount })), ccyRef);
  const cashCur = cashMain.currency;
  const cashOf = (m: string) => cashRows.filter((c) => c.month === m && c.currency === cashCur).reduce((s, c) => s + c.amount, 0);
  const cashNow = cashOf(curMonth);
  const cashPrevToDate = cashRows.filter((c) => c.month === prevMonth && c.currency === cashCur).reduce((s, c) => s + c.toSameDay, 0);
  const cashTrend = trendPct(cashNow, cashPrevToDate);
  const monthName = (ym: string, style: "long" | "short") => fmt.dateTime(new Date(`${ym}-15T12:00:00Z`), { month: style, timeZone: "UTC" });

  // Pipeline pondéré
  const pipeRows = data.pipeline.map((p) => ({ stage: String(p.stage), currency: String(p.currency), n: Number(p.n), weighted: Number(p.weighted), newN: Number(p.new_n), noProb: Number(p.no_prob) }));
  const pipeMain = mainCurrency(pipeRows.map((p) => ({ currency: p.currency, amount: p.weighted })), ccyRef).currency ?? pipeRows[0]?.currency ?? null;
  const pipeNoProb = pipeRows.reduce((s, p) => s + p.noProb, 0);
  const pipeOpen = pipeRows.reduce((s, p) => s + p.n, 0), pipeNew = pipeRows.reduce((s, p) => s + p.newN, 0);
  const pipeOthers = [...new Set(pipeRows.filter((p) => p.currency !== pipeMain && p.weighted > 0).map((p) => p.currency))];
  const pipeByStage = OPEN_STAGES.map((s, i) => ({ stage: s, i, value: pipeRows.filter((p) => p.stage === s && p.currency === pipeMain).reduce((a, p) => a + p.weighted, 0) }));
  const pipeTotal = pipeByStage.reduce((a, p) => a + p.value, 0);

  // Santé des projets
  const hc = { critique: portfolio.filter((p) => p.health === "critique").length, vigilance: portfolio.filter((p) => p.health === "vigilance").length, ok: portfolio.filter((p) => p.health === "ok").length };

  // Créances échues par ancienneté (devise principale)
  const aging = data.overdueAll.map((i) => ({ currency: String(i.currency), amount: Number(i.open), bucket: agingBucket(Number(i.days_late)) }));
  const agingCur = mainCurrency(aging, ccyRef).currency;
  const agingOthers = mainCurrency(aging, ccyRef).others;
  const buckets = [0, 1, 2, 3].map((b) => ({ b, amount: aging.filter((a) => a.currency === agingCur && a.bucket === b).reduce((s, a) => s + a.amount, 0),
    n: aging.filter((a) => a.currency === agingCur && a.bucket === b).length }));
  const agingTotal = buckets.reduce((s, b) => s + b.amount, 0);
  const agingMax = Math.max(...buckets.map((b) => b.amount), 0);

  const tiles = 1 + (financeView ? 1 : 0) + (businessView ? 1 : 0) + 1;
  const SHOWN = 18;

  return (
    <div className="mx-auto max-w-7xl">
      {header(<><span className="font-medium text-fg">{summary}</span> <span className="block text-xs sm:inline">{freshness}</span></>)}
      {tabs}

      <div className={`mb-4 grid gap-3 sm:grid-cols-2 ${tiles >= 4 ? "xl:grid-cols-4" : "xl:grid-cols-3"}`}>
        <StatTile label={t("today.dash.week")} value={`${done} / ${planned}`} href="/today?vue=tout#actions"
          sub={t("today.dash.weekSub")}
          trend={done + donePrev === 0 ? null : { text: t("today.dash.vsLastWeek", { diff: weekDiff > 0 ? `+${weekDiff}` : String(weekDiff) }), tone: weekDiff >= 0 ? "ok" : "neutral" }}>
          <Ring value={done} max={planned} label={t("today.dash.weekRing", { done, planned })} />
        </StatTile>

        {financeView && (
          <StatTile label={t("today.dash.cashIn", { month: monthName(curMonth, "long") })} href="/finance"
            value={cashCur ? compact(cashNow, cashCur) : "—"}
            sub={cashCur ? (cashMain.others.length ? t("today.dash.otherCurrencies", { list: cashMain.others.join(", ") }) : undefined) : t("today.dash.noCash")}
            trend={cashTrend === null ? null : { text: t("today.dash.vsLastMonth", { pct: cashTrend > 0 ? `+${cashTrend}` : String(cashTrend) }), tone: cashTrend >= 0 ? "ok" : "danger" }}>
            {cashCur && <MiniBars label={t("today.dash.cashChart", { currency: cashCur })}
              points={months.map((m) => ({ key: m, label: monthName(m, "short"), value: cashOf(m), title: `${monthName(m, "long")} : ${money(cashOf(m), cashCur)}` }))} />}
          </StatTile>
        )}

        {businessView && (
          <StatTile label={t("today.dash.pipeline")} href="/business"
            value={pipeMain ? compact(pipeTotal, pipeMain) : "—"}
            sub={<>{t("today.dash.pipelineSub", { n: pipeOpen, new: pipeNew })}{pipeOthers.length ? ` · ${t("today.dash.otherCurrencies", { list: pipeOthers.join(", ") })}` : ""}
              {pipeNoProb > 0 && <span className="block text-warn">{t("today.dash.noProbability", { n: pipeNoProb })}</span>}</>}>
            {pipeMain && pipeTotal > 0 && <>
              <Segments label={t("today.dash.pipelineChart")} parts={pipeByStage.map((p) => ({ key: p.stage, value: p.value, className: STAGE_RAMP[p.i] ?? "bg-accent",
                title: `${t(`enums.opportunityStage.${p.stage}`)} : ${money(p.value, pipeMain)}` }))} />
              <p className="mt-1.5 flex justify-between text-xs text-muted"><span>{t(`enums.opportunityStage.${OPEN_STAGES[0]}`)}</span><span>{t(`enums.opportunityStage.${OPEN_STAGES[OPEN_STAGES.length - 1]}`)}</span></p>
            </>}
          </StatTile>
        )}

        <StatTile label={t("today.dash.health")} value={String(portfolio.length)} href="/projects" sub={t("today.dash.healthSub")}>
          <Segments label={t("today.dash.healthChart", hc)} parts={(["critique", "vigilance", "ok"] as const).map((h) => ({ key: h, value: hc[h], className: HEALTH_DOT[h],
            title: `${t(`today.health.${h}`)} : ${hc[h]}` }))} />
          <p className="mt-1.5 flex flex-wrap gap-x-3 text-xs text-muted">
            {(["critique", "vigilance", "ok"] as const).map((h) => <span key={h}><span className="font-semibold text-fg">{hc[h]}</span> {t(`today.health.${h}`).toLowerCase()}</span>)}
          </p>
        </StatTile>
      </div>

      <div className="mb-4 grid gap-4 lg:grid-cols-5">
        <Panel id="focus" title={t("today.dash.focus")} className="lg:col-span-3" link={{ href: "/today?vue=tout", label: t("common.seeAll") }}>
          {focus.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
              <p className="font-medium">{t("today.dash.focusEmpty")}</p></div>
          ) : (
            <ol className="space-y-2">
              {focus.map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta}
                control={f.actionId ? <CompleteActionButton id={f.actionId} title={f.title} /> : undefined} />)}
            </ol>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            {decisions.length > 0 && <Chip href="/today?vue=tout#decisions" label={t("today.decisions")} count={decisions.length} tone="warn" />}
            {alerts.length > 0 && <Chip href="/today?vue=tout#alertes" label={t("today.alerts")} count={alerts.length} tone="danger" />}
            {priorities.length > 0 && <Chip href="/today?vue=tout#actions" label={t("today.dash.myActions")} count={priorities.length} tone="accent" />}
            {data.inbox && Number(data.inbox.todo) > 0 && <Chip href="/inbox" label={t("today.inbox")} count={Number(data.inbox.todo)} tone="neutral" />}
          </div>
        </Panel>

        <Panel id="portefeuille" title={t("today.portfolio")} className="lg:col-span-2" link={{ href: "/today?vue=tout#portefeuille", label: t("common.seeAll") }}>
          {watchTruncated && <p role="status" className="mb-2 text-xs text-warn">{t("today.watchTruncated", { n: WATCH_MAX })}</p>}
          {portfolio.length === 0 ? <p className="text-sm text-muted">{t("today.portfolioEmpty")}</p> : <>
            <ul className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {portfolio.slice(0, portfolio.length > SHOWN ? SHOWN - 1 : SHOWN).map((p) => (
                <HealthTile key={p.id} href={`/projects/${p.id}`} code={p.code} health={p.health}
                  reason={p.reasons[0] ?? t(`today.health.${p.health}`)}
                  title={`${p.code} · ${p.title}\n${t(`today.health.${p.health}`)}${p.reasons.length ? ` : ${p.reasons.join(", ")}` : ""}\n${t("today.nextMilestone")} : ${p.next_ms_title ? `${p.next_ms_title}${p.next_ms_due ? ` (${when(p.next_ms_due)})` : ""}` : t("today.noMilestone")}`} />
              ))}
              {portfolio.length > SHOWN && <li><Link href="/projects" className="grid min-h-14 place-items-center rounded-lg border border-dashed border-border text-sm font-semibold text-muted hover:text-fg">
                +{portfolio.length - SHOWN + 1}</Link></li>}
            </ul>
            <Legend items={(["critique", "vigilance", "ok"] as const).map((h) => ({ label: t(`today.health.${h}`), className: HEALTH_DOT[h] }))} />
          </>}
        </Panel>
      </div>

      <div className={`grid gap-4 ${showFinance ? "lg:grid-cols-5" : ""}`}>
        <div className={showFinance ? "min-w-0 lg:col-span-3" : "min-w-0"}>
          <Suspense fallback={<Card><Skeleton className="h-32 w-full" /></Card>}>
            <NextDays items={data.dayItems} today={today} from={cal.from} day={cal.day} timeZone={timeZone} userId={user.userId} tenantId={user.tenantId} />
          </Suspense>
        </div>
        {showFinance && (
          <Panel id="creances" title={t("today.dash.receivables")} className="lg:col-span-2" link={{ href: "/finance?view=creances", label: t("common.seeAll") }}>
            {!agingCur ? <p className="text-sm text-muted">{t("today.kpi.receivablesNone")}</p> : <>
              <p className="text-3xl font-bold tabular-nums text-fg">{compact(agingTotal, agingCur)}</p>
              <p className="mb-3 text-sm text-muted">{t("today.dash.receivablesSub", { n: buckets.reduce((s, b) => s + b.n, 0) })}
                {agingOthers.length ? ` · ${t("today.dash.otherCurrencies", { list: agingOthers.join(", ") })}` : ""}</p>
              <ul className="space-y-2" aria-label={t("today.dash.receivablesChart", { currency: agingCur })}>
                {buckets.map((b) => (
                  <li key={b.b} className="grid grid-cols-[4.5rem_1fr_auto] items-center gap-2 text-sm" title={`${t(`today.dash.aging.${b.b}`)} : ${money(b.amount, agingCur)} (${b.n})`}>
                    <span className="text-muted">{t(`today.dash.aging.${b.b}`)}</span>
                    <span className="h-3 rounded-r bg-surface-2">
                      {b.amount > 0 && <span className={`block h-3 rounded-r ${AGING_RAMP[b.b]}`} style={{ width: `${Math.max(3, (b.amount / agingMax) * 100)}%` }} />}
                    </span>
                    <span className="tabular-nums text-fg">{b.amount > 0 ? compact(b.amount, agingCur) : "—"}</span>
                  </li>
                ))}
              </ul>
            </>}
          </Panel>
        )}
      </div>
    </div>
  );
}

const HEALTH_DOT: Record<Health, string> = { critique: "bg-danger", vigilance: "bg-warn", ok: "bg-ok" };
const HEALTH_TONE: Record<Health, "danger" | "warn" | "ok"> = { critique: "danger", vigilance: "warn", ok: "ok" };
/** Une seule teinte (accent), du plus clair (détectée) au plus foncé (négociation). */
const STAGE_RAMP = ["bg-accent/25", "bg-accent/35", "bg-accent/45", "bg-accent/55", "bg-accent/70", "bg-accent/85", "bg-accent"];
/** Ancienneté : intensité croissante d'une seule teinte. */
const AGING_RAMP = ["bg-danger/40", "bg-danger/60", "bg-danger/80", "bg-danger"];
