import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { CreateRecordButton } from "@/components/records/record-panel";
import { RiskBadge, StatusBadge } from "@/components/status-badges";
import { Alert, Badge, Card, PageHeader } from "@/components/ui/feedback";
import { can } from "@/lib/auth/permissions";
import { requireUser, dbAsCurrentUser } from "@/lib/auth/session";
import { daysBetween, prioritize } from "@/lib/domain/today";
import { loadFavorites } from "@/lib/queries/favorites";
import { aiStatus } from "@/lib/ai/client";
import { loadOptions } from "@/lib/queries/options";
import { TodayActionControls } from "./today-client";

export const metadata = { title: "Aujourd'hui" };
export const dynamic = "force-dynamic";
type R = Record<string, unknown>;

function Section({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  return (
    <Card>
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold">{title}{count !== undefined && <Badge>{count}</Badge>}</h2>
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
  const today = now.toISOString().slice(0, 10);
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
           (SELECT count(*)::int FROM risks r WHERE r.project_id = p.id AND r.status <> 'clos' AND r.criticity >= 15) AS crit_risks
         FROM projects p WHERE p.status IN ('actif','suspendu','preparation') AND p.archived_at IS NULL`,
      loadOptions(tx, ["users", "projects"]),
    ]);
    const overdue = can(user.role, "finance.project") ? await tx`SELECT i.id, i.number, i.currency, i.due_date::text, p.id AS project_id, p.code, o.name AS org,
        (i.amount_ttc - coalesce((SELECT sum(amount) FROM payment_allocations WHERE invoice_id = i.id), 0)
          - coalesce((SELECT sum(amount_ttc) FROM invoices c WHERE c.credited_invoice_id = i.id AND c.status = 'validee'), 0))::text AS open
      FROM invoices i JOIN projects p ON p.id = i.project_id JOIN organizations o ON o.id = i.org_id
      WHERE i.direction = 'client' AND i.kind = 'facture' AND i.status = 'validee' AND i.due_date < current_date ORDER BY i.due_date LIMIT 30` : [];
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
    return { ai: (await aiStatus(tx)).ok, inbox, plansDue, toValidate, suspended, actions, milestones, risks, reservations, watch, options, overdue: overdue.filter((x) => Number(x.open) > 0).slice(0, 10), toApprove, bizDue, favorites };
  });

  const priorities = prioritize(data.actions as unknown as (R & { status: string; priority: number; due_date: string | null })[], today);
  type WatchRow = { id: string; code: string; title: string; status: string; late_ms: number; blocking: number; crit_risks: number };
  const watch = (data.watch as unknown as WatchRow[])
    .map((p) => {
      const reasons: string[] = [];
      if (p.status === "suspendu") reasons.push(t("today.reason.suspended"));
      if (Number(p.blocking) > 0) reasons.push(t("today.reason.projectBlocking", { count: Number(p.blocking) }));
      if (Number(p.late_ms) > 0) reasons.push(t("today.reason.projectOverdue", { count: Number(p.late_ms) }));
      if (Number(p.crit_risks) > 0) reasons.push(t("today.reason.projectRisk", { count: Number(p.crit_risks) }));
      return { ...p, reasons, weight: Number(p.blocking) * 3 + Number(p.late_ms) * 2 + Number(p.crit_risks) * 2 + (p.status === "suspendu" ? 2 : 0) };
    })
    .filter((p) => p.reasons.length > 0)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 10);

  return (
    <>
      <PageHeader title={t("today.greeting", { name: user.fullName.split(" ")[0] ?? "" })}
        description={t("common.freshness", { date: fmt.dateTime(now, { dateStyle: "full", timeStyle: "short" }) })}
        actions={<div className="flex flex-wrap gap-2">
          {data.ai && <Link href="/assistant" className="inline-flex h-9 items-center rounded-md border border-border bg-surface px-4 text-sm font-medium hover:bg-surface-2">{t("ai.assistant.briefing")}</Link>}
          <CreateRecordButton kind="action" title={t("projects.newAction")} label={t("projects.newAction")} options={data.options}
          context={{ owner_id: user.userId }} defaultOpen={sp.newAction === "1"} /></div>} />
      <div className="grid gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          <Section title={t("today.priorities")} count={priorities.length}>
            {priorities.length === 0 ? <p className="text-sm text-muted">{t("today.prioritiesEmpty")}</p> : (
              <ul className="divide-y divide-border">
                {priorities.map((a) => (
                  <li key={String(a.id)} className="flex flex-wrap items-start justify-between gap-2 py-2">
                    <div className="min-w-0">
                      <p className="font-medium">{String(a.title)}</p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-muted">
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
          <Section title={t("today.blocked")} count={watch.length}>
            {watch.length === 0 ? <p className="text-sm text-muted">{t("today.blockedEmpty")}</p> : (
              <ul className="divide-y divide-border text-sm">
                {watch.map((p) => (
                  <li key={String(p.id)} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <Link href={`/projects/${p.id}`} className="font-medium hover:underline"><span className="font-mono text-xs text-muted">{String(p.code)}</span> {String(p.title)}</Link>
                    <span className="flex flex-wrap items-center gap-1">
                      <StatusBadge kind="projectStatus" value={String(p.status)} />
                      {p.reasons.map((r) => <Badge key={r} tone="warn">{r}</Badge>)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
          <Section title={t("today.milestones")} count={data.milestones.length}>
            {data.milestones.length === 0 ? <p className="text-sm text-muted">{t("today.milestonesEmpty")}</p> : (
              <ul className="divide-y divide-border text-sm">
                {data.milestones.map((m) => {
                  const diff = daysBetween(today, String(m.due_date));
                  return (
                    <li key={String(m.id)} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <Link href={`/projects/${m.project_id}?tab=planning`} className="hover:underline"><span className="font-mono text-xs text-muted">{String(m.code)}</span> {String(m.title)}</Link>
                      <span className={diff < 0 ? "text-danger" : "text-muted"}>
                        {d(m.due_date)} · {diff < 0 ? t("today.reason.msOverdue", { days: -diff }) : diff === 0 ? t("common.today") : t("common.inDays", { days: diff })}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>
        </div>
        <div className="space-y-4">
          <Section title={t("today.reservations")} count={data.reservations.length}>
            {data.reservations.length === 0 ? <p className="text-sm text-muted">{t("today.reservationsEmpty")}</p> : (
              <ul className="space-y-2 text-sm">
                {data.reservations.map((r) => (
                  <li key={String(r.id)}><Link href={`/projects/${r.project_id}?tab=risques`} className="hover:underline">
                    <span className="font-mono text-xs text-muted">{String(r.code)}</span> {String(r.title)}</Link>
                    <span className="block text-xs text-muted">{t("common.since", { days: Math.max(0, daysBetween(new Date(String(r.created_at)).toISOString().slice(0, 10), today)) })}</span></li>
                ))}
              </ul>
            )}
          </Section>
          <Section title={t("today.risks")} count={data.risks.length}>
            {data.risks.length === 0 ? <p className="text-sm text-muted">{t("today.risksEmpty")}</p> : (
              <ul className="space-y-2 text-sm">
                {data.risks.map((r) => (
                  <li key={String(r.id)} className="flex items-start justify-between gap-2">
                    <Link href={`/projects/${r.project_id}?tab=risques`} className="hover:underline"><span className="font-mono text-xs text-muted">{String(r.code)}</span> {String(r.title)}</Link>
                    <RiskBadge criticity={Number(r.criticity)} />
                  </li>
                ))}
              </ul>
            )}
          </Section>
          {can(user.role, "finance.project") && (
            <Section title={t("finance.kpi.receivableDue")} count={data.overdue.length}>
              {data.overdue.length === 0 ? <p className="text-sm text-muted">{t("finance.receivables.empty")}</p> : (
                <ul className="space-y-2 text-sm">
                  {data.overdue.map((i) => (
                    <li key={String(i.id)}><Link href={`/projects/${i.project_id}?tab=finances`} className="hover:underline">
                      <span className="font-mono text-xs text-muted">{String(i.code)}</span> {String(i.number)} · {String(i.org)}</Link>
                      <span className="block text-xs text-danger">{fmt.number(Number(i.open), { style: "currency", currency: String(i.currency) })} · {t("finance.receivables.daysLate", { n: daysBetween(String(i.due_date), today) })}</span></li>
                  ))}
                </ul>
              )}
            </Section>
          )}
          <Section title={t("favorites.title")} count={data.favorites.length}>
            {data.favorites.length === 0 ? <p className="text-sm text-muted">{t("favorites.empty")}</p> : (
              <ul className="space-y-1.5 text-sm">
                {data.favorites.map((f) => (
                  <li key={`${f.kind}-${f.id}`}><Link href={f.href} className="hover:underline">
                    {f.code ? <span className="font-mono text-xs text-muted">{f.code} </span> : null}{f.title}</Link>
                    <span className="ml-1 text-xs text-muted">· {t(`favorites.kind.${f.kind}`)}</span></li>
                ))}
              </ul>
            )}
          </Section>
          {can(user.role, "business.view") && (
            <Section title={t("today.business")} count={data.bizDue.length}>
              {data.bizDue.length === 0 ? <p className="text-sm text-muted">{t("today.businessEmpty")}</p> : (
                <ul className="space-y-2 text-sm">
                  {data.bizDue.map((b) => {
                    const due = String(b.due), diff = daysBetween(today, due);
                    return (
                      <li key={`${b.kind}-${b.id}`}><Link href={`/business/opportunities/${b.opp_id}`} className="hover:underline">{String(b.title)}</Link>
                        <span className={`block text-xs ${diff < 0 ? "text-danger" : "text-muted"}`}>{t(`today.businessKind.${b.kind}`)} · {d(due)} · {diff < 0 ? t("today.reason.msOverdue", { days: -diff }) : diff === 0 ? t("common.today") : t("common.inDays", { days: diff })}</span></li>
                    );
                  })}
                </ul>
              )}
            </Section>
          )}
          {data.toApprove.length > 0 && (
            <Section title={t("finance.po.approve")} count={data.toApprove.length}>
              <ul className="space-y-2 text-sm">
                {data.toApprove.map((po) => (
                  <li key={String(po.id)}><Link href={`/projects/${po.project_id}?tab=achats`} className="hover:underline">
                    <span className="font-mono text-xs text-muted">{String(po.code)}</span> {String(po.reference)} · {String(po.supplier)}</Link></li>
                ))}
              </ul>
            </Section>
          )}
          {data.inbox && (Number(data.inbox.todo) > 0 || data.inbox.conn_error) && (
            <Section title={t("today.inbox")} count={Number(data.inbox.todo)}>
              <p className="text-sm"><Link href="/inbox" className="text-accent hover:underline">{t("today.inboxTodo", { n: Number(data.inbox.todo) })}</Link></p>
              {data.inbox.conn_error ? <p className="mt-1 text-xs text-danger"><Link href="/inbox/connection" className="hover:underline">{t("today.mailError")}</Link></p> : null}
            </Section>
          )}
          {data.suspended.length > 0 && (
            <Section title={t("today.suspended")} count={data.suspended.length}>
              <ul className="space-y-2 text-sm">
                {data.suspended.map((i) => (
                  <li key={String(i.id)}><Link href={`/biomedical/interventions/${i.id}`} className="hover:underline">
                    <span className="font-mono text-xs text-muted">{String(i.code)}</span> {String(i.title)}</Link>
                    <span className="block text-xs text-danger">{t("today.reason.suspended", { reason: String(i.reason ?? "—") })}</span></li>
                ))}
              </ul>
            </Section>
          )}
          {data.toValidate.length > 0 && (
            <Section title={t("today.toValidate")} count={data.toValidate.length}>
              <ul className="space-y-2 text-sm">
                {data.toValidate.map((i) => (
                  <li key={String(i.id)}><Link href={`/biomedical/interventions/${i.id}`} className="hover:underline">
                    <span className="font-mono text-xs text-muted">{String(i.code)}</span> {String(i.title)}</Link></li>
                ))}
              </ul>
            </Section>
          )}
          {data.plansDue.length > 0 && (
            <Section title={t("today.maintenanceOverdue")} count={data.plansDue.length}>
              <ul className="space-y-2 text-sm">
                {data.plansDue.map((m) => (
                  <li key={String(m.id)}><Link href={`/biomedical/equipment/${m.equipment_id}`} className="hover:underline">
                    <span className="font-mono text-xs text-muted">{String(m.code)}</span> {String(m.label)}</Link>
                    <span className="block text-xs text-danger">{d(m.next_due_on)}</span></li>
                ))}
              </ul>
            </Section>
          )}
          <Alert tone="info">{t("today.agendaPending")}</Alert>
        </div>
      </div>
    </>
  );
}
