import { getFormatter, getTranslations } from "next-intl/server";
import { FocusItem, Legend, Panel, Segments, StatTile, type FocusKind } from "@/components/today/dashboard";
import { invoiceSummary, opportunitySummary, sumByCurrency, type ByCurrency, type OrgInvoice, type OrgOpportunity } from "@/lib/domain/organization";
import { addDays, daysBetween } from "@/lib/domain/today";
import type { OrgScope } from "@/lib/queries/organizations";

type R = Record<string, unknown>;
/** Une remise d'offre à moins de ce nombre de jours est signalée. */
export const ORG_DEADLINE_DAYS = 14;
const OPEN_PO = new Set(["demande", "approuvee", "envoyee", "recue_partielle"]);

/**
 * Fiche organisation — tableau de bord (2026-12-10), calculé sur les lignes déjà chargées (RLS) :
 * opportunités et pipeline pondéré, projets, reste à encaisser (finance) ou contrats, commandes en cours (achats) ou parc ;
 * « À faire maintenant » = factures échues, prochaines actions dépassées, remises d'offre proches, organisation sans contact ;
 * complétude de la fiche et issue des opportunités.
 */
export async function OrgDashboard({ org, data, scope, today, canEdit }: {
  org: R; scope: OrgScope; today: string; canEdit: boolean;
  data: { contacts: R[]; sites: R[]; opportunities: R[]; projects: R[]; contracts: R[]; invoices: R[]; orders: R[]; equipment: R[] };
}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const d = (iso: string) => fmt.dateTime(new Date(`${iso}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const money = (list: ByCurrency) => list.length ? list.map((x) => fmt.number(Number(x.amount), { style: "currency", currency: x.currency })).join(" + ") : "—";
  const archived = !!org.archived_at;

  const opp = opportunitySummary(data.opportunities as unknown as OrgOpportunity[]);
  const inv = invoiceSummary(data.invoices as unknown as OrgInvoice[], today);
  const activeProjects = data.projects.filter((p) => p.status === "actif" || p.status === "preparation" || p.status === "suspendu");
  const openOrders = data.orders.filter((o) => OPEN_PO.has(String(o.status)));
  const engaged = sumByCurrency(openOrders, (o) => String(o.currency), (o) => String(o.amount_ht));

  type Focus = { key: string; kind: FocusKind; title: string; sub: string; href: string; cta: string };
  const focus: Focus[] = [];
  const lateInv = (data.invoices as unknown as (OrgInvoice & { id: string; number: string })[])
    .filter((i) => Number(i.open) > 0 && i.due_date != null && i.due_date < today).sort((a, b) => a.due_date!.localeCompare(b.due_date!));
  for (const i of lateInv.slice(0, 4)) {
    const amount = fmt.number(Number(i.open), { style: "currency", currency: i.currency });
    focus.push({ key: `i-${i.id}`, kind: i.direction === "client" ? "receivable" : "po", href: `/finance/invoices/${i.id}`, cta: t("orgDash.cta.open"),
      title: t(i.direction === "client" ? "orgDash.f.receivable" : "orgDash.f.payable", { number: i.number ?? "—", amount }),
      sub: t("orgDash.f.lateSub", { date: d(i.due_date!), days: daysBetween(i.due_date!, today) }) });
  }
  for (const o of data.opportunities) {
    if (focus.length >= 8) break;
    if (["gagne", "perdu", "abandonne"].includes(String(o.stage))) continue;
    const next = o.next_action_date ? String(o.next_action_date) : null;
    const deadline = o.deadline ? String(o.deadline) : null;
    if (next && next < today) focus.push({ key: `n-${o.id}`, kind: "action", href: `/business/opportunities/${o.id}`, cta: t("orgDash.cta.open"),
      title: t("orgDash.f.nextAction", { title: String(o.next_action ?? o.title) }), sub: t("orgDash.f.nextActionSub", { title: String(o.title), date: d(next) }) });
    else if (deadline && deadline >= today && deadline <= addDays(today, ORG_DEADLINE_DAYS)) focus.push({ key: `d-${o.id}`, kind: "business", href: `/business/opportunities/${o.id}`, cta: t("orgDash.cta.open"),
      title: t("orgDash.f.deadline", { title: String(o.title) }), sub: t("orgDash.f.deadlineSub", { date: d(deadline), days: daysBetween(today, deadline) }) });
  }
  if (!archived && canEdit && data.contacts.filter((c) => !c.archived_at).length === 0)
    focus.push({ key: "contact", kind: "action", href: "#org-contacts", cta: t("orgDash.cta.add"), title: t("orgDash.f.contact"), sub: t("orgDash.f.contactSub") });

  const kinds = (org.kinds as string[] | null) ?? [];
  const steps = [
    { key: "kinds", ok: kinds.length > 0 },
    { key: "country", ok: !!org.country },
    { key: "address", ok: !!(org.address || org.city) },
    { key: "reach", ok: !!(org.email || org.phone) },
    { key: "taxId", ok: !!org.tax_id },
    { key: "contact", ok: data.contacts.some((c) => !c.archived_at) },
  ];
  const okSteps = steps.filter((s) => s.ok).length;
  const outcome = [
    { key: "open", value: opp.open, className: "bg-accent", label: t("orgDash.open") },
    { key: "won", value: opp.won, className: "bg-ok", label: t("orgDash.won") },
    { key: "lost", value: opp.lost, className: "bg-muted/50", label: t("orgDash.lost") },
  ];

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {scope.business && (
          <StatTile label={t("orgDash.opportunities")} value={fmt.number(opp.open)} href="#org-opportunites"
            sub={t("orgDash.opportunitiesSub", { pipeline: money(opp.weighted), won: opp.won })} />
        )}
        {scope.projects && (
          <StatTile label={t("orgDash.projects")} value={fmt.number(activeProjects.length)} href="#org-projets"
            sub={t("orgDash.projectsSub", { total: data.projects.length, contracts: data.contracts.length })} />
        )}
        {scope.finance ? (
          <StatTile label={t("orgDash.receivable")} value={money(inv.receivable.total)} href="#org-factures"
            sub={t("orgDash.receivableSub", { n: inv.receivable.count, payable: money(inv.payable.total) })}
            trend={inv.receivable.late ? { text: t("orgDash.late", { n: inv.receivable.late, amount: money(inv.receivable.lateTotal) }), tone: "danger" } : null} />
        ) : null}
        {scope.purchases ? (
          <StatTile label={t("orgDash.orders")} value={fmt.number(openOrders.length)} href="#org-commandes"
            sub={t("orgDash.ordersSub", { amount: money(engaged), total: data.orders.length })} />
        ) : scope.biomedical ? (
          <StatTile label={t("orgDash.equipment")} value={fmt.number(Math.min(data.equipment.length, 100)) + (data.equipment.length > 100 ? "+" : "")} href="#org-parc"
            sub={t("orgDash.equipmentSub", { sites: data.sites.filter((s) => !s.archived_at).length })} />
        ) : null}
      </div>
      <div className="mb-6 grid gap-4 lg:grid-cols-5">
        <Panel id="org-a-faire" title={t("orgDash.focus")} className="lg:col-span-3">
          {focus.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
              <p className="font-medium">{archived ? t("orgDash.archived") : t("orgDash.allClear")}</p></div>
          ) : (
            <ol className="space-y-2">{focus.map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}</ol>
          )}
        </Panel>
        <Panel id="org-fiche" title={t("orgDash.cycle", { ok: okSteps, total: steps.length })} className="lg:col-span-2">
          <ul className="mb-4 space-y-1.5 text-sm">
            {steps.map((s) => (
              <li key={s.key} className="flex items-center gap-2">
                <span aria-hidden className={s.ok ? "text-ok" : "text-muted"}>{s.ok ? "✓" : "○"}</span>
                <span>{t(`orgDash.step.${s.key}`)}</span>
                <span className="sr-only">{s.ok ? t("invoiceDash.done") : t("invoiceDash.todo")}</span>
              </li>
            ))}
          </ul>
          {scope.business && opp.open + opp.won + opp.lost > 0 && (
            <>
              <h3 className="mb-2 text-xs font-medium text-muted">{t("orgDash.outcome")}</h3>
              <Segments label={t("orgDash.outcomeChart", { open: opp.open, won: opp.won, lost: opp.lost })}
                parts={outcome.map((x) => ({ key: x.key, value: x.value, className: x.className, title: `${x.label} : ${x.value}` }))} />
              <Legend items={outcome.map((x) => ({ label: `${x.label} (${x.value})`, className: x.className }))} />
            </>
          )}
        </Panel>
      </div>
    </>
  );
}
