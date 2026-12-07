import Link from "next/link";
import { Suspense } from "react";
import { getFormatter, getTimeZone, getTranslations } from "next-intl/server";
import { CreateRecordButton } from "@/components/records/record-panel";
import { RiskBadge, StatusBadge } from "@/components/status-badges";
import { Badge, Card, PageHeader, Skeleton } from "@/components/ui/feedback";
import { AgendaCard } from "@/components/agenda/agenda-card";
import { can } from "@/lib/auth/permissions";
import { requireUser, dbAsCurrentUser } from "@/lib/auth/session";
import { daysBetween, prioritize, projectHealth, totalsByCurrency, type Health } from "@/lib/domain/today";
import { VAT_RECOVERY_LATE_MONTHS } from "@/lib/domain/finance";
import { loadFavorites } from "@/lib/queries/favorites";
import { aiStatus } from "@/lib/ai/client";
import { loadOptions } from "@/lib/queries/options";
import { TodayActionControls } from "./today-client";

export const metadata = { title: "Aujourd'hui" };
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

export default async function TodayPage({ searchParams }: { searchParams: Promise<{ newAction?: string }> }) {
  const user = await requireUser();
  const sp = await searchParams;
  const t = await getTranslations();
  const fmt = await getFormatter();
  const now = new Date();
  const timeZone = await getTimeZone();
  // Date du jour dans le fuseau de l'utilisateur (et non en UTC)
  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const d = (v: unknown) => fmt.dateTime(new Date(String(v)), { dateStyle: "medium" });

  const data = await dbAsCurrentUser(async (tx) => {
    const [actions, milestones, risks, reservations, watch, options] = await Promise.all([
      tx`SELECT a.id, a.title, a.status, a.priority, a.due_date::text, a.project_id, a.version, a.owner_id, a.description, a.blocked_reason, a.external_url, a.source_activity_id,
               p.code AS project_code
         FROM actions a LEFT JOIN projects p ON p.id = a.project_id
         WHERE a.owner_id = ${user.userId} AND a.status IN ('a_faire','en_cours','bloquee') LIMIT 300`,
      tx`SELECT m.id, m.title, m.due_date::text, m.status, p.id AS project_id, p.code FROM milestones m JOIN projects p ON p.id = m.project_id
         WHERE m.status NOT IN ('atteint','annule') AND p.status IN ('preparation','actif','suspendu') AND m.due_date <= current_date + 14
         ORDER BY m.due_date LIMIT 20`,
      tx`SELECT r.id, r.title, r.criticity, r.mitigation, p.id AS project_id, p.code FROM risks r JOIN projects p ON p.id = r.project_id
         WHERE r.status <> 'clos' AND r.criticity >= 15 AND p.status NOT IN ('cloture_final','annule') ORDER BY r.criticity DESC, r.created_at DESC LIMIT 10`,
      tx`SELECT r.id, r.title, r.created_at, p.id AS project_id, p.code FROM reservations r JOIN projects p ON p.id = r.project_id
         WHERE r.status <> 'levee' AND r.is_blocking ORDER BY r.created_at LIMIT 10`,
      tx`SELECT p.id, p.code, p.title, p.status,
           (SELECT count(*)::int FROM milestones m WHERE m.project_id = p.id AND m.status NOT IN ('atteint','annule') AND m.due_date < current_date) AS late_ms,
           (SELECT count(*)::int FROM reservations r WHERE r.project_id = p.id AND r.status <> 'levee' AND r.is_blocking) AS blocking,
           (SELECT count(*)::int FROM risks r WHERE r.project_id = p.id AND r.status <> 'clos' AND r.criticity >= 15) AS crit_risks,
           nm.title AS next_ms_title, nm.due_date::text AS next_ms_due
         FROM projects p
         LEFT JOIN LATERAL (SELECT m.title, m.due_date FROM milestones m WHERE m.project_id = p.id AND m.status NOT IN ('atteint','annule')
           ORDER BY m.due_date NULLS LAST LIMIT 1) nm ON true
         WHERE p.status IN ('actif','suspendu','preparation') AND p.archived_at IS NULL ORDER BY p.code LIMIT 100`,
      loadOptions(tx, ["users", "projects"]),
    ]);
    const overdue = can(user.role, "finance.project") ? await tx`SELECT i.id, i.number, i.currency, i.due_date::text, p.id AS project_id, p.code, o.name AS org,
        (i.amount_ttc - coalesce((SELECT sum(amount) FROM payment_allocations WHERE invoice_id = i.id), 0)
          - coalesce((SELECT sum(amount_ttc) FROM invoices c WHERE c.credited_invoice_id = i.id AND c.status = 'validee'), 0))::text AS open
      FROM invoices i JOIN projects p ON p.id = i.project_id JOIN organizations o ON o.id = i.org_id
      WHERE i.direction = 'client' AND i.kind = 'facture' AND i.status = 'validee' AND i.due_date < current_date ORDER BY i.due_date LIMIT 30` : [];
    // TVA récupérable en retard (décision V1 : 1 mois après la date de facture)
    const vatLate = can(user.role, "finance.view") ? await tx`SELECT i.currency, sum(i.tax_amount)::text AS amount, count(*)::int AS n
      FROM invoices i LEFT JOIN vat_recoveries v ON v.invoice_id = i.id
      WHERE i.direction = 'fournisseur' AND i.kind = 'facture' AND i.status = 'validee' AND i.tax_amount > 0
        AND coalesce(v.status, 'a_recuperer') IN ('a_recuperer','declaree')
        AND (i.issue_date + make_interval(months => ${VAT_RECOVERY_LATE_MONTHS}))::date < current_date
      GROUP BY i.currency ORDER BY i.currency` : [];
    const favorites = await loadFavorites(tx);
    // Échéances commerciales (14 jours, retards inclus) : remise d'offre, prochaine action, réponse fournisseur attendue
    const bizDue = can(user.role, "business.view") ? await tx`
      SELECT id, kind, title, due::text AS due, opp_id FROM (
        SELECT o.id, 'deadline' AS kind, o.title, o.deadline AS due, o.id AS opp_id FROM opportunities o
          WHERE o.archived_at IS NULL AND o.stage NOT IN ('gagne','perdu','abandonne') AND o.deadline <= current_date + 14
        UNION ALL
        SELECT o.id, 'next_action', coalesce(o.next_action, o.title), o.next_action_date, o.id FROM opportunities o
          WHERE o.archived_at IS NULL AND o.stage NOT IN ('gagne','perdu','abandonne') AND o.next_action_date <= current_date + 14
        UNION ALL
        SELECT r.id, 'rfq', r.title, r.due_date, r.opportunity_id FROM rfqs r
          WHERE r.status = 'envoyee' AND r.due_date <= current_date + 14
      ) x ORDER BY due, title LIMIT 10` : [];
    const goNoGo = can(user.role, "business.view") ? await tx`SELECT o.id, o.title, o.deadline::text FROM opportunities o
      WHERE o.archived_at IS NULL AND o.stage = 'go_nogo' AND o.go_decision IS NULL ORDER BY o.deadline NULLS LAST LIMIT 10` : [];
    const toApprove = can(user.role, "purchases.approve") ? await tx`SELECT po.id, po.reference, po.project_id, p.code, o.name AS supplier FROM purchase_orders po
      JOIN projects p ON p.id = po.project_id JOIN organizations o ON o.id = po.supplier_org_id WHERE po.status = 'demande' ORDER BY po.created_at LIMIT 10` : [];
    const bio = can(user.role, "biomedical.view");
    const plansDue = bio ? await tx`SELECT mp.id, mp.label, mp.next_due_on::text, e.id AS equipment_id, e.code FROM maintenance_plans mp JOIN equipment e ON e.id = mp.equipment_id
      WHERE mp.active AND mp.next_due_on < current_date AND e.archived_at IS NULL ORDER BY mp.next_due_on LIMIT 10` : [];
    const toValidate = can(user.role, "biomedical.validate") ? await tx`SELECT i.id, i.code, i.title FROM interventions i
      WHERE i.status = 'terminee' AND app.project_manage_ok(i.tenant_id, i.project_id) ORDER BY i.updated_at LIMIT 10` : [];
    // Autorisations d'exploitation suspendues par une réserve bloquante (à traiter par une personne habilitée)
    const suspended = bio ? await tx`SELECT i.id, i.code, i.title, i.suspended_at, r.title AS reason FROM interventions i
      LEFT JOIN reservations r ON r.id = i.suspended_reservation_id WHERE i.authorization_status = 'suspendue' ORDER BY i.suspended_at DESC LIMIT 10` : [];
    const inbox = can(user.role, "inbox.use") ? (await tx`SELECT
        (SELECT count(*)::int FROM inbox_items WHERE owner_id = ${user.userId} AND status = 'a_traiter') AS todo,
        (SELECT status FROM connections WHERE provider = 'mail' AND user_id = ${user.userId}) AS conn_status,
        (SELECT last_error FROM connections WHERE provider = 'mail' AND user_id = ${user.userId}
           AND last_error_at > coalesce(last_success_at, '-infinity')) AS conn_error`)[0] : null;
    return { ai: (await aiStatus(tx)).ok, inbox, plansDue, toValidate, suspended, actions, milestones, risks, reservations, watch, options, overdue: overdue.filter((x) => Number(x.open) > 0).slice(0, 10), toApprove, bizDue, favorites, goNoGo, vatLate };
  });

  const priorities = prioritize(data.actions as unknown as (R & { status: string; priority: number; due_date: string | null })[], today);
  const late = priorities.filter((a) => a.reasons.some((r) => r.key === "overdue")).length;
  const soon = priorities.filter((a) => a.reasons.some((r) => r.key === "dueToday" || r.key === "dueSoon")).length;
  type WatchRow = { id: string; code: string; title: string; status: string; late_ms: number; blocking: number; crit_risks: number; next_ms_title: string | null; next_ms_due: string | null };
  const portfolio = (data.watch as unknown as WatchRow[]).map((p) => {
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
  const watchCount = portfolio.filter((p) => p.health !== "ok").length;

  // Décisions attendues : tout ce qui attend un arbitrage ou une validation de l'utilisateur
  const decisions = [
    ...data.toApprove.map((po) => ({ key: `po-${po.id}`, kind: "po", href: `/projects/${po.project_id}?tab=achats`, code: String(po.code), label: `${po.reference} · ${po.supplier}` })),
    ...data.goNoGo.map((o) => ({ key: `go-${o.id}`, kind: "gonogo", href: `/business/opportunities/${o.id}`, code: "", label: String(o.title) })),
    ...data.suspended.map((i) => ({ key: `au-${i.id}`, kind: "authorization", href: `/biomedical/interventions/${i.id}`, code: String(i.code), label: String(i.title) })),
    ...data.toValidate.map((i) => ({ key: `iv-${i.id}`, kind: "intervention", href: `/biomedical/interventions/${i.id}`, code: String(i.code), label: String(i.title) })),
  ];
  const lateMs = data.milestones.filter((m) => daysBetween(today, String(m.due_date)) < 0).length;
  const nextMs = data.milestones.find((m) => daysBetween(today, String(m.due_date)) >= 0) ?? data.milestones[0];
  const when = (iso: string) => {
    const diff = daysBetween(today, iso);
    return diff < 0 ? t("today.reason.msOverdue", { days: -diff }) : diff === 0 ? t("common.today") : t("common.inDays", { days: diff });
  };
  const showFinance = can(user.role, "finance.project");
  const receivables = totalsByCurrency(data.overdue.map((i) => ({ currency: String(i.currency), amount: Number(i.open) })));
  const money = (amount: number, currency: string) => fmt.number(amount, { style: "currency", currency, maximumFractionDigits: 0 });

  // Alertes : une seule liste, triée par gravité (réserves bloquantes, risques critiques, jalons dépassés, créances, TVA, commercial, maintenance, messagerie)
  type AlertRow = { key: string; kind: string; href: string; code?: string; label: string; detail?: string; tone: "danger" | "warn" | "neutral"; risk?: number };
  const alerts: AlertRow[] = [
    ...data.reservations.map((r) => ({ key: `r-${r.id}`, kind: "reservation", href: `/projects/${r.project_id}?tab=risques`, code: String(r.code), label: String(r.title), tone: "danger" as const,
      detail: t("common.since", { days: Math.max(0, daysBetween(new Date(String(r.created_at)).toISOString().slice(0, 10), today)) }) })),
    ...data.risks.map((r) => ({ key: `k-${r.id}`, kind: "risk", href: `/projects/${r.project_id}?tab=risques`, code: String(r.code), label: String(r.title), tone: "danger" as const, risk: Number(r.criticity) })),
    ...data.milestones.filter((m) => daysBetween(today, String(m.due_date)) < 0).map((m) => ({ key: `m-${m.id}`, kind: "milestone", href: `/projects/${m.project_id}?tab=planning`,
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
  ];
  const alertCount = alerts.length;

  const healthDot: Record<Health, string> = { critique: "bg-danger", vigilance: "bg-warn", ok: "bg-ok" };
  const healthTone: Record<Health, "danger" | "warn" | "ok"> = { critique: "danger", vigilance: "warn", ok: "ok" };

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title={t("today.greeting", { name: user.fullName.split(" ")[0] ?? "" })}
        description={t("common.freshness", { date: fmt.dateTime(now, { dateStyle: "full", timeStyle: "short" }) })}
        actions={<div className="flex flex-wrap gap-2">
          {data.ai && <Link href="/assistant" className="inline-flex h-9 items-center rounded-md border border-border bg-surface px-4 text-sm font-medium hover:bg-surface-2">{t("ai.assistant.briefing")}</Link>}
          <CreateRecordButton kind="action" title={t("projects.newAction")} label={t("projects.newAction")} options={data.options}
          context={{ owner_id: user.userId }} defaultOpen={sp.newAction === "1"} /></div>} />

      {/* Chiffres clés : chaque carte mène au détail */}
      <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Kpi href="#actions" label={t("today.kpi.priorities")} value={late + soon} tone={late > 0 ? "danger" : undefined}
          sub={t("today.kpi.prioritiesSub", { late })} />
        <Kpi href="#decisions" label={t("today.kpi.decisions")} value={decisions.length} tone={decisions.length > 0 ? "warn" : undefined}
          sub={t("today.kpi.decisionsSub")} />
        <Kpi href="#alertes" label={t("today.kpi.alerts")} value={alertCount} tone={alertCount > 0 ? "danger" : undefined}
          sub={showFinance && receivables.length > 0 ? t("today.kpi.alertsReceivables", { amounts: receivables.map((r) => money(r.amount, r.currency)).join(" · ") }) : t("today.kpi.alertsSub")} />
        <Kpi href="#portefeuille" label={t("today.kpi.watch")} value={watchCount} tone={portfolio.some((p) => p.health === "critique") ? "danger" : watchCount > 0 ? "warn" : undefined}
          sub={t("today.kpi.watchSub", { total: portfolio.length })} />
      </div>

      {/* Briefing déterministe, calculé à partir des données ci-dessous */}
      <section className="mb-4 rounded-lg border border-accent/30 bg-accent/5 p-4" aria-labelledby="briefing-title">
        <h2 id="briefing-title" className="mb-2 text-sm font-semibold text-fg">{t("today.briefing")}</h2>
        <ul className="space-y-1 text-sm text-fg">
          <li>{late + soon > 0 ? t("today.briefingActions", { late, soon }) : t("today.briefingActionsNone")}</li>
          <li>{nextMs ? t("today.briefingNext", { title: String(nextMs.title), project: String(nextMs.code), when: `${d(nextMs.due_date)}, ${when(String(nextMs.due_date))}` }) : t("today.briefingNextNone")}
            {lateMs > 0 ? <> {t("today.briefingLateMs", { count: lateMs })}</> : null}</li>
          <li>{data.reservations.length + data.risks.length + decisions.length > 0
            ? t("today.briefingBlocking", { reservations: data.reservations.length, risks: data.risks.length, decisions: decisions.length })
            : t("today.briefingBlockingNone")}</li>
        </ul>
      </section>

      {/* Décisions et alertes : ce qui demande une intervention, avant les listes de suivi */}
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

        <Section id="alertes" title={t("today.alerts")} count={alertCount}>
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
            {portfolio.length === 0 ? <p className="text-sm text-muted">{t("today.portfolioEmpty")}</p> : (
              <ul className="divide-y divide-border text-sm">
                {portfolio.map((p) => (
                  <li key={p.id} className="py-3 first:pt-0 last:pb-0">
                    <Link href={`/projects/${p.id}`} className="flex items-center gap-2 font-medium text-fg hover:underline">
                      <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${healthDot[p.health]}`} aria-hidden />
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
                      <Badge tone={healthTone[p.health]}>{t(`today.health.${p.health}`)}</Badge>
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

function Kpi({ href, label, value, sub, tone }: { href: string; label: string; value: number; sub: string; tone?: "danger" | "warn" }) {
  return (
    <Link href={href} className="group min-w-0 rounded-lg border border-border bg-surface p-3 transition-colors sm:p-4 hover:border-accent/50 hover:bg-surface-2/40">
      <p className="truncate text-sm text-muted">{label}</p>
      <p className={`mt-1 text-2xl font-semibold tabular-nums sm:text-3xl ${tone === "danger" ? "text-danger" : tone === "warn" ? "text-warn" : "text-fg"}`}>{value}</p>
      <p className="mt-1 truncate text-xs text-muted">{sub}</p>
    </Link>
  );
}
