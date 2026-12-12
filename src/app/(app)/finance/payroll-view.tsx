import Link from "next/link";
import { currencyRef } from "@/lib/queries/currency-ref";
import { getFormatter, getTranslations } from "next-intl/server";
import { DataTable } from "@/components/list/data-table";
import { FocusItem, Panel, Ring, StatTile } from "@/components/today/dashboard";
import { EmptyState } from "@/components/ui/feedback";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { D } from "@/lib/domain/money";
import { splitPayrollByProject } from "@/lib/domain/payroll";
import { mainCurrency } from "@/lib/domain/today";
import { cn } from "@/lib/utils";

export const PAYROLL_MODES = ["personnes", "projets", "versements"] as const;
export type PayrollMode = (typeof PAYROLL_MODES)[number];

type Money = Map<string, number>; // devise → montant (jamais additionnées entre elles)
const addTo = (m: Money, ccy: string, v: number) => m.set(ccy, (m.get(ccy) ?? 0) + v);

/**
 * Finances › Trésorerie › Paie (refonte 2026-12-09, demande utilisateur) : la paie détaillée par personne et par projet.
 * Salariés : lignes de paie (coût employeur) réparties selon les affectations RH du mois ; consultants et sous-traitants :
 * factures fournisseur validées rattachées à la personne (HT, payé, reste dû) sur le projet de la facture.
 * Données sensibles : admin, direction, finance (RLS). Les versements mensuels restent dans l'onglet « Versements ».
 */
export async function PayrollOverview({ entity, mode, from, to }: { entity: string | null; mode: Exclude<PayrollMode, "versements">; from: string; to: string }) {
  const ccyRef = await currencyRef(entity);
  const t = await getTranslations();
  const fmt = await getFormatter();
  const fromDay = `${from}-01`, toDay = `${to}-01`;
  const data = await dbAsCurrentUser(async (tx) => {
    const scopeRun = entity ? tx`r.legal_entity_id = ${entity}` : tx`true`;
    const scopeProj = entity ? tx`pr.legal_entity_id = ${entity}` : tx`true`;
    const lines = await tx`SELECT l.person_id, p.full_name, p.job_title, r.period::text AS period, r.currency, l.total_cost::text AS cost, l.net_pay::text AS net
      FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id JOIN hr_people p ON p.id = l.person_id
      WHERE r.period BETWEEN ${fromDay}::date AND ${toDay}::date AND ${scopeRun}`;
    const allocs = await tx`SELECT a.person_id, a.month::text AS month, a.project_id, a.percent::text AS percent
      FROM hr_allocations a WHERE a.month BETWEEN ${fromDay}::date AND ${toDay}::date
        AND a.person_id IN (SELECT l.person_id FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id WHERE r.period BETWEEN ${fromDay}::date AND ${toDay}::date)`;
    const consultants = await tx`SELECT ip.person_id, p.full_name, o.name AS org, i.id, i.number, i.project_id, i.currency, i.kind,
        (CASE WHEN i.kind = 'avoir' THEN -1 ELSE 1 END * i.amount_ht)::text AS ht,
        (SELECT coalesce(sum(amount), 0) FROM payment_allocations WHERE invoice_id = i.id)::text AS paid, i.amount_ttc::text AS ttc
      FROM invoice_people ip JOIN invoices i ON i.id = ip.invoice_id JOIN hr_people p ON p.id = ip.person_id JOIN projects pr ON pr.id = i.project_id
      LEFT JOIN organizations o ON o.id = p.employer_org_id
      WHERE i.status = 'validee' AND i.issue_date BETWEEN ${fromDay}::date AND (${toDay}::date + interval '1 month' - interval '1 day')::date AND ${scopeProj}`;
    const projectIds = [...new Set([...allocs.map((a) => String(a.project_id)), ...consultants.map((c) => String(c.project_id))])];
    const projects = projectIds.length ? await tx`SELECT id, code, title FROM projects WHERE id = ANY(${projectIds}::uuid[])` : [];
    // À faire : versements du période sans détail, factures de consultants connus non rattachées
    const undetailed = await tx`SELECT r.id, r.reference, r.period::text AS period FROM payroll_runs r
      WHERE r.period BETWEEN ${fromDay}::date AND ${toDay}::date AND ${scopeRun} AND NOT EXISTS (SELECT 1 FROM payroll_lines l WHERE l.run_id = r.id)
      ORDER BY r.period DESC LIMIT 10`;
    const unlinked = await tx`SELECT i.id, i.number, o.name AS org FROM invoices i JOIN organizations o ON o.id = i.org_id JOIN projects pr ON pr.id = i.project_id
      WHERE i.direction = 'fournisseur' AND i.status = 'validee' AND ${scopeProj}
        AND EXISTS (SELECT 1 FROM hr_people p WHERE p.employer_org_id = i.org_id AND p.archived_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM invoice_people ip WHERE ip.invoice_id = i.id)
      ORDER BY i.issue_date DESC LIMIT 10`;
    return { lines, allocs, consultants, projects, undetailed, unlinked };
  });

  const money = (v: number, ccy: string) => fmt.number(v, { style: "currency", currency: ccy, maximumFractionDigits: 0 });
  const fmtMoney = (m: Money) => [...m].filter(([, v]) => v !== 0).map(([c, v]) => money(v, c)).join(" · ") || "—";
  const projectOf = new Map(data.projects.map((p) => [String(p.id), { code: String(p.code), title: String(p.title) }]));
  const monthLabel = (iso: string) => fmt.dateTime(new Date(`${iso.slice(0, 7)}-15T12:00:00Z`), { month: "short", year: "numeric", timeZone: "UTC" });

  const shares = splitPayrollByProject(
    data.lines.map((l) => ({ personId: String(l.person_id), month: String(l.period), currency: String(l.currency), cost: String(l.cost) })),
    data.allocs.map((a) => ({ personId: String(a.person_id), month: String(a.month), projectId: String(a.project_id), percent: String(a.percent) })));

  // Salariés par personne
  type Emp = { id: string; name: string; job: string | null; months: Set<string>; cost: Money; net: Money; projects: Map<string, Money> };
  const emps = new Map<string, Emp>();
  for (const l of data.lines) {
    const id = String(l.person_id);
    const e = emps.get(id) ?? { id, name: String(l.full_name), job: (l.job_title as string) ?? null, months: new Set(), cost: new Map(), net: new Map(), projects: new Map() };
    e.months.add(String(l.period));
    addTo(e.cost, String(l.currency), Number(l.cost));
    if (l.net !== null) addTo(e.net, String(l.currency), Number(l.net));
    emps.set(id, e);
  }
  for (const s of shares) {
    const e = emps.get(s.personId)!;
    const k = s.projectId ?? "";
    addTo(e.projects.get(k) ?? e.projects.set(k, new Map()).get(k)!, s.currency, s.amount.toNumber());
  }
  // Consultants par personne
  type Ext = { id: string; name: string; org: string | null; invoices: number; ht: Money; open: Money; projects: Map<string, Money> };
  const exts = new Map<string, Ext>();
  for (const c of data.consultants) {
    const id = String(c.person_id);
    const e = exts.get(id) ?? { id, name: String(c.full_name), org: (c.org as string) ?? null, invoices: 0, ht: new Map(), open: new Map(), projects: new Map() };
    e.invoices++;
    addTo(e.ht, String(c.currency), Number(c.ht));
    if (c.kind === "facture") addTo(e.open, String(c.currency), Math.max(0, D(String(c.ttc)).minus(String(c.paid)).toNumber()));
    const k = String(c.project_id);
    addTo(e.projects.get(k) ?? e.projects.set(k, new Map()).get(k)!, String(c.currency), Number(c.ht));
    exts.set(id, e);
  }
  // Par projet : salariés + consultants, avec les personnes
  type Proj = { id: string; staff: Money; ext: Money; people: Map<string, { name: string; amount: Money; external: boolean }> };
  const projs = new Map<string, Proj>();
  const proj = (k: string) => projs.get(k) ?? projs.set(k, { id: k, staff: new Map(), ext: new Map(), people: new Map() }).get(k)!;
  for (const s of shares) {
    const p = proj(s.projectId ?? "");
    addTo(p.staff, s.currency, s.amount.toNumber());
    const who = p.people.get(s.personId) ?? p.people.set(s.personId, { name: emps.get(s.personId)!.name, amount: new Map(), external: false }).get(s.personId)!;
    addTo(who.amount, s.currency, s.amount.toNumber());
  }
  for (const c of data.consultants) {
    const p = proj(String(c.project_id));
    addTo(p.ext, String(c.currency), Number(c.ht));
    const id = String(c.person_id);
    const who = p.people.get(id) ?? p.people.set(id, { name: String(c.full_name), amount: new Map(), external: true }).get(id)!;
    addTo(who.amount, String(c.currency), Number(c.ht));
  }

  // Indicateurs (devise principale ; autres devises signalées)
  const staffTotal = new Map<string, number>(); for (const e of emps.values()) for (const [c, v] of e.cost) addTo(staffTotal, c, v);
  const extTotal = new Map<string, number>(); for (const e of exts.values()) for (const [c, v] of e.ht) addTo(extTotal, c, v);
  const extOpen = new Map<string, number>(); for (const e of exts.values()) for (const [c, v] of e.open) addTo(extOpen, c, v);
  const { currency: ccy } = mainCurrency([...staffTotal, ...extTotal].map(([currency, amount]) => ({ currency, amount })), ccyRef);
  const allocated = shares.filter((s) => s.projectId && s.currency === ccy).reduce((a, s) => a + s.amount.toNumber(), 0);
  const staffMain = ccy ? staffTotal.get(ccy) ?? 0 : 0;
  const projName = (k: string) => (k ? `${projectOf.get(k)?.code ?? "?"}` : t("finance.payroll.offProject"));
  const chips = (m: Map<string, Money>) => [...m].sort((a, b) => (a[0] === "" ? 1 : b[0] === "" ? -1 : 0)).map(([k, v]) => (
    <span key={k || "hors"} className={cn("inline-block rounded-md px-1.5 py-0.5 text-xs", k ? "bg-accent/10" : "bg-surface-2 text-muted")}>
      {k ? <Link href={`/projects/${k}?tab=finances`} className="hover:underline">{projName(k)}</Link> : projName(k)} {fmtMoney(v)}</span>));
  const base = `/finance?view=paie${entity ? `&entity=${entity}` : ""}&from=${from}&to=${to}`;

  const focus = [
    ...data.unlinked.map((i) => ({ key: `i-${i.id}`, kind: "po" as const, title: t("finance.payroll.focus.unlinked", { number: String(i.number) }), sub: String(i.org),
      href: `/finance/invoices/${i.id}`, cta: t("finance.payroll.focus.link") })),
    ...data.undetailed.map((r) => ({ key: `r-${r.id}`, kind: "action" as const, title: t("finance.payroll.focus.undetailed", { ref: String(r.reference) }), sub: monthLabel(String(r.period)),
      href: `/finance/payroll/${r.id}`, cta: t("finance.payroll.focus.detail") })),
  ];

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("finance.payroll.kpi.staff")} value={ccy && staffTotal.get(ccy) ? money(staffTotal.get(ccy)!, ccy) : "—"} sub={t("finance.payroll.kpi.staffSub", { n: emps.size })} />
        <StatTile label={t("finance.payroll.kpi.consultants")} value={ccy && extTotal.get(ccy) ? money(extTotal.get(ccy)!, ccy) : "—"} sub={t("finance.payroll.kpi.consultantsSub", { n: exts.size })}
          trend={ccy && (extOpen.get(ccy) ?? 0) > 0 ? { text: t("finance.payroll.kpi.open", { amount: money(extOpen.get(ccy)!, ccy) }), tone: "warn" } : null} />
        <StatTile label={t("finance.payroll.kpi.allocated")} value={staffMain > 0 ? `${Math.round((allocated / staffMain) * 100)} %` : "—"} sub={t("finance.payroll.kpi.allocatedSub")}>
          {staffMain > 0 ? <Ring value={allocated} max={staffMain} label={t("finance.payroll.kpi.allocatedRing", { pct: Math.round((allocated / staffMain) * 100) })} /> : null}
        </StatTile>
        <StatTile label={t("finance.payroll.kpi.projects")} value={String([...projs.keys()].filter(Boolean).length)} sub={t("finance.payroll.kpi.projectsSub")} />
      </div>
      {focus.length > 0 && (
        <Panel id="paie-a-faire" title={t("finance.payroll.focus.title")} className="mb-4">
          <ol className="space-y-2">{focus.slice(0, 5).map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}</ol>
          {focus.length > 5 && <p className="mt-2 text-xs text-muted">{t("finance.payroll.focus.more", { n: focus.length - 5 })}</p>}
        </Panel>
      )}

      {mode === "personnes" ? (
        <>
          <h2 className="mb-2 mt-2 text-sm font-semibold">{t("finance.payroll.staff")}</h2>
          {emps.size === 0 ? <EmptyState title={t("finance.payroll.noStaff")} /> : (
            <DataTable rows={[...emps.values()].sort((a, b) => a.name.localeCompare(b.name))} rowKey={(e) => e.id} columns={[
              { key: "p", header: t("finance.payroll.lines.person"), render: (e) => <><Link href={`/resources/hr/${e.id}`} className="font-medium hover:underline">{e.name}</Link>
                {e.job ? <span className="block text-xs text-muted">{e.job}</span> : null}</> },
              { key: "m", header: t("finance.payroll.months"), className: "whitespace-nowrap", hideOnMobile: true, render: (e) => [...e.months].sort().map(monthLabel).join(", ") },
              { key: "c", header: t("finance.payroll.lines.total"), className: "text-right whitespace-nowrap font-medium", render: (e) => fmtMoney(e.cost) },
              { key: "n", header: t("finance.payroll.lines.netCol"), className: "text-right whitespace-nowrap", hideOnMobile: true, render: (e) => fmtMoney(e.net) },
              { key: "pr", header: t("finance.payroll.byProject"), render: (e) => <span className="flex flex-wrap gap-1">{chips(e.projects)}</span> },
            ]} />
          )}
          <h2 className="mb-2 mt-6 text-sm font-semibold">{t("finance.payroll.consultants.title")}</h2>
          {exts.size === 0 ? <EmptyState title={t("finance.payroll.consultants.empty")} /> : (
            <DataTable rows={[...exts.values()].sort((a, b) => a.name.localeCompare(b.name))} rowKey={(e) => e.id} columns={[
              { key: "p", header: t("finance.payroll.lines.person"), render: (e) => <><Link href={`/resources/hr/${e.id}`} className="font-medium hover:underline">{e.name}</Link>
                {e.org ? <span className="block text-xs text-muted">{e.org}</span> : null}</> },
              { key: "i", header: t("finance.payroll.consultants.invoices"), className: "text-right", hideOnMobile: true, render: (e) => String(e.invoices) },
              { key: "h", header: t("finance.payroll.consultants.ht"), className: "text-right whitespace-nowrap font-medium", render: (e) => fmtMoney(e.ht) },
              { key: "o", header: t("finance.payroll.open"), className: "text-right whitespace-nowrap", render: (e) => fmtMoney(e.open) },
              { key: "pr", header: t("finance.payroll.byProject"), render: (e) => <span className="flex flex-wrap gap-1">{chips(e.projects)}</span> },
            ]} />
          )}
        </>
      ) : (
        projs.size === 0 ? <EmptyState title={t("finance.payroll.noStaff")} /> : (
          <DataTable rows={[...projs.values()].sort((a, b) => (a.id === "" ? 1 : b.id === "" ? -1 : projName(a.id).localeCompare(projName(b.id))))} rowKey={(p) => p.id || "hors"} columns={[
            { key: "p", header: t("finance.payroll.project"), render: (p) => p.id
              ? <><Link href={`/projects/${p.id}?tab=finances`} className="font-medium hover:underline">{projName(p.id)}</Link><span className="block text-xs text-muted">{projectOf.get(p.id)?.title}</span></>
              : <span className="text-muted">{projName(p.id)}</span> },
            { key: "s", header: t("finance.payroll.staff"), className: "text-right whitespace-nowrap", render: (p) => fmtMoney(p.staff) },
            { key: "e", header: t("finance.payroll.consultants.title"), className: "text-right whitespace-nowrap", render: (p) => fmtMoney(p.ext) },
            { key: "w", header: t("finance.payroll.people"), render: (p) => <span className="flex flex-wrap gap-1">{[...p.people].sort((a, b) => a[1].name.localeCompare(b[1].name)).map(([id, w]) => (
              <span key={id} className={cn("inline-block rounded-md px-1.5 py-0.5 text-xs", w.external ? "bg-warn/10" : "bg-accent/10")}>
                <Link href={`/resources/hr/${id}`} className="hover:underline">{w.name}</Link> {fmtMoney(w.amount)}</span>))}</span> },
          ]} />
        )
      )}
      <p className="mt-3 text-xs text-muted">{t("finance.payroll.hint2")} <Link href={`${base}&mode=versements`} className="text-accent underline">{t("finance.payroll.modes.versements")}</Link></p>
    </>
  );
}
