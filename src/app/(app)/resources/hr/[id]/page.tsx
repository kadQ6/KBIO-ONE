import Link from "next/link";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { AllocationForm, HrDelete } from "@/components/hr/hr-client";
import { DataTable } from "@/components/list/data-table";
import { CreateRecordButton, EditRecordTrigger } from "@/components/records/record-panel";
import { StatusBadge } from "@/components/status-badges";
import { Badge, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { missionConflicts, rateAt, rateTotal, type HrRate } from "@/lib/domain/hr";
import { D, type Decimal } from "@/lib/domain/money";
import { loadOptions } from "@/lib/queries/options";
import { loadPerson } from "@/lib/queries/hr";
import { PersonDashboard } from "./person-dashboard";
import { serverToday } from "@/lib/time/server";
import { titled } from "@/i18n/metadata";

export const generateMetadata = titled("person");
type R = Record<string, unknown>;

/** Fiche RH : employeur, coût employeur mensuel (rôles habilités), affectations mensuelles par projet, bilan et notes de frais. */
export default async function PersonPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePage("hr.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const costs = can(user.role, "hr.costs");
  const t = await getTranslations();
  const fmt = await getFormatter();
  const money = (v: unknown, ccy: string) => fmt.number(Number(v), { style: "currency", currency: ccy });
  const d = (v: unknown) => (v ? fmt.dateTime(new Date(String(v)), { dateStyle: "medium" }) : "—");
  const mo = (v: unknown) => fmt.dateTime(new Date(String(v)), { month: "short", year: "numeric" });
  const data = await dbAsCurrentUser(async (tx) => {
    const r = await loadPerson(tx, id, costs);
    return r ? { ...r, options: await loadOptions(tx, ["entities", "organizations", "users", "projects", "hrPeople"]) } : null;
  });
  if (!data) notFound();
  const { person: p, allocations, rates, expenses, absences, missions } = data;
  const conflicts = missionConflicts(missions as unknown as { id: string; start_on: string; end_on: string; status: string }[], absences as unknown as { start_on: string; end_on: string }[]);
  const span = (r: R) => `${d(r.start_on)} → ${d(r.end_on)}`;
  const today = await serverToday();

  // Bilan par projet (coût = coût mensuel en vigueur × %, dans la devise du coût) — rôles habilités uniquement
  type Line = { code: string; title: string; projectId: string; fte: Decimal; cost: Map<string, Decimal>; unpriced: number; expenses: Decimal; ccy: string };
  const balance = new Map<string, Line>();
  const line = (pid: string, code: string, title: string, ccy: string) => balance.get(pid) ?? balance.set(pid, { code, title, projectId: pid, fte: D(0), cost: new Map(), unpriced: 0, expenses: D(0), ccy }).get(pid)!;
  for (const a of allocations as unknown as R[]) {
    const l = line(String(a.project_id), String(a.project_code), String(a.project_title), String(a.project_currency));
    l.fte = l.fte.plus(D(String(a.percent)).div(100));
    const r = rateAt(rates as unknown as HrRate[], String(a.month));
    if (!r) l.unpriced++;
    else l.cost.set(r.currency, (l.cost.get(r.currency) ?? D(0)).plus(rateTotal(r).mul(String(a.percent)).div(100)));
  }
  for (const e of expenses as unknown as R[]) {
    if (e.status !== "approuvee" && e.status !== "remboursee") continue;
    const l = line(String(e.project_id), String(e.project_code), "", String(e.project_currency));
    l.expenses = l.expenses.plus(String(e.amount_project));
  }
  const employer = p.entity_code ? `${p.entity_code} — ${p.entity_name}` : String(p.org_name ?? "—");

  return (
    <>
      <Breadcrumbs items={[{ label: t("resources.title"), href: "/resources?tab=tableau" }, { label: t("hr.title"), href: "/resources?tab=hr" }, { label: String(p.full_name) }]} />
      <PageHeader title={String(p.full_name)}
        description={<span className="inline-flex flex-wrap items-center gap-2">{p.employer_org_id ? <Badge tone="info">{t("hr.external")}</Badge> : null}
          {p.archived_at ? <Badge tone="neutral">{t("common.archived")}</Badge> : null}
          <span>{[p.job_title, employer, t(`enums.hrContractType.${p.contract_type}`)].filter(Boolean).join(" · ")}</span></span>}
        actions={costs ? <EditRecordTrigger kind="hrPerson" title={String(p.full_name)} initial={p} options={data.options}
          className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-surface-2">{t("common.edit")}</EditRecordTrigger> : null} />

      <p id="rh-entete" className="mb-4 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
        <span>{t("hr.period")} : <span className="text-fg">{d(p.start_on)} → {p.end_on ? d(p.end_on) : "…"}</span></span>
        <span>{t("fields.user_id")} : <span className="text-fg">{String(p.user_name ?? "—")}</span></span>
        <span>{t("hr.countInFinance")} : <span className="text-fg">{p.count_in_finance ? t("common.yes") : t("hr.notCounted")}</span></span>
      </p>

      <PersonDashboard p={p} allocations={allocations as unknown as R[]} rates={rates as unknown as R[]} expenses={expenses as unknown as R[]}
        absences={absences as unknown as R[]} missions={missions as unknown as R[]} today={today} costs={costs} />

      {((p.skills as string[]).length > 0 || (p.languages as string[]).length > 0) && (
        <div className="mb-6 flex flex-wrap items-center gap-1 text-sm">
          {(p.skills as string[]).map((k) => <Badge key={k}>{k}</Badge>)}
          {(p.languages as string[]).map((k) => <Badge key={k} tone="info">{k}</Badge>)}
        </div>
      )}

      <section id="rh-missions" className="mb-6 scroll-mt-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("hr.missions.title")}</h2>
          {!p.archived_at && <CreateRecordButton kind="hrMission" title={t("hr.missions.new")} label={t("hr.missions.new")} size="sm" variant="outline"
            context={{ person_id: id }} options={data.options} />}
        </div>
        {conflicts.length > 0 && <p className="mb-2 text-xs text-danger" role="status">{t("hr.missions.conflict", { n: conflicts.length })}</p>}
        {missions.length === 0 ? <p className="text-sm text-muted">{t("hr.missions.empty")}</p> : (
          <DataTable rows={missions as unknown as R[]} rowKey={(m) => String(m.id)} columns={[
            { key: "d", header: t("hr.missions.dates"), className: "whitespace-nowrap", render: (m) => span(m) },
            { key: "w", header: t("fields.destination"), render: (m) => <><EditRecordTrigger kind="hrMission" title={String(m.purpose)} initial={m} context={{ person_id: id }} options={data.options}>
              {String(m.destination)}{m.country ? ` (${m.country})` : ""}</EditRecordTrigger>
              <span className="block text-xs text-muted">{[m.project_code, m.purpose, m.transport, m.lodging].filter(Boolean).join(" · ")}</span></> },
            { key: "s", header: t("fields.status"), render: (m) => <StatusBadge kind="hrMissionStatus" value={String(m.status)} /> },
            { key: "x", header: "", className: "text-right", render: (m) => <HrDelete kind="mission" id={String(m.id)} /> },
          ]} />
        )}
      </section>

      <section id="rh-absences" className="mb-6 scroll-mt-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("hr.absences.title")}</h2>
          {costs && <CreateRecordButton kind="hrAbsence" title={t("hr.absences.new")} label={t("hr.absences.new")} size="sm" variant="outline" context={{ person_id: id }} />}
        </div>
        <p className="mb-2 text-xs text-muted">{t("hr.absences.hint")}</p>
        {absences.length === 0 ? <p className="text-sm text-muted">{t("hr.absences.empty")}</p> : (
          <DataTable rows={absences as unknown as R[]} rowKey={(a) => String(a.id)} columns={[
            { key: "d", header: t("hr.missions.dates"), className: "whitespace-nowrap", render: (a) => costs
              ? <EditRecordTrigger kind="hrAbsence" title={t("hr.absences.title")} initial={a} context={{ person_id: id }}>{span(a)}</EditRecordTrigger> : span(a) },
            { key: "k", header: t("fields.kind"), render: (a) => t(`enums.hrAbsenceKind.${a.kind}`) },
            { key: "n", header: t("fields.note"), render: (a) => String(a.note ?? "") },
            ...(costs ? [{ key: "x", header: "", className: "text-right", render: (a: R) => <HrDelete kind="absence" id={String(a.id)} /> }] : []),
          ]} />
        )}
      </section>

      {costs && (
        <section id="rh-couts" className="mb-6 scroll-mt-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">{t("hr.rates.title")}</h2>
            <CreateRecordButton kind="hrCostRate" title={t("hr.rates.new")} label={t("hr.rates.new")} size="sm" variant="outline"
              context={{ person_id: id }} defaults={{ effective_from: `${today.slice(0, 7)}-01`, currency: String((rates[0] as R | undefined)?.currency ?? "EUR") }} />
          </div>
          <p className="mb-2 text-xs text-muted">{t("hr.rates.hint")}</p>
          {rates.length === 0 ? <p className="text-sm text-muted">{t("hr.noCost")}</p> : (
            <DataTable rows={rates as unknown as R[]} rowKey={(r) => String(r.id)} columns={[
              { key: "f", header: t("fields.effective_from"), render: (r) => <EditRecordTrigger kind="hrCostRate" title={t("hr.rates.title")} initial={r} context={{ person_id: id }}>{mo(r.effective_from)}</EditRecordTrigger> },
              { key: "g", header: t("fields.gross_salary"), className: "text-right whitespace-nowrap", render: (r) => money(r.gross_salary, String(r.currency)) },
              { key: "c", header: t("fields.employer_charges"), className: "text-right whitespace-nowrap", render: (r) => money(r.employer_charges, String(r.currency)) },
              { key: "o", header: t("fields.other_costs"), className: "text-right whitespace-nowrap", render: (r) => money(r.other_costs, String(r.currency)) },
              { key: "t", header: t("hr.monthlyCost"), className: "text-right whitespace-nowrap font-semibold", render: (r) => money(rateTotal(r as unknown as HrRate).toString(), String(r.currency)) },
              { key: "x", header: "", className: "text-right", render: (r) => <HrDelete kind="costRate" id={String(r.id)} /> },
            ]} />
          )}
        </section>
      )}

      <section id="rh-affectations" className="mb-6 scroll-mt-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("hr.alloc.title")}</h2>
        </div>
        {!p.archived_at && <div className="mb-2"><AllocationForm personId={id} projects={data.options.projects ?? []} month={`${today.slice(0, 7)}-01`} /></div>}
        {allocations.length === 0 ? <p className="text-sm text-muted">{t("hr.alloc.empty")}</p> : (
          <DataTable rows={allocations as unknown as R[]} rowKey={(r) => String(r.id)} columns={[
            { key: "m", header: t("fields.month"), className: "whitespace-nowrap", render: (r) => mo(r.month) },
            { key: "p", header: t("hr.alloc.project"), render: (r) => <Link href={`/projects/${r.project_id}`} className="text-accent hover:underline">{String(r.project_code)}
              <span className="block text-xs text-muted">{String(r.project_title)}</span></Link> },
            { key: "v", header: t("hr.alloc.percent"), className: "text-right", render: (r) => `${fmt.number(Number(r.percent))} %` },
            { key: "x", header: "", className: "text-right", render: (r) => (costs || r.manage) ? <HrDelete kind="allocation" id={String(r.id)} /> : null },
          ]} />
        )}
      </section>

      {costs && balance.size > 0 && (
        <section className="mb-6">
          <h2 className="mb-2 text-sm font-semibold">{t("hr.balance.byProject")}</h2>
          <DataTable rows={[...balance.values()]} rowKey={(l) => l.projectId} columns={[
            { key: "p", header: t("hr.alloc.project"), render: (l) => <Link href={`/projects/${l.projectId}?tab=finances`} className="text-accent hover:underline">{l.code}</Link> },
            { key: "f", header: t("hr.balance.fte"), className: "text-right", render: (l) => fmt.number(l.fte.toNumber()) },
            { key: "c", header: t("hr.balance.cost"), className: "text-right whitespace-nowrap", render: (l) => <>{[...l.cost].map(([c, v]) => money(v.toString(), c)).join(" + ") || "—"}
              {l.unpriced > 0 ? <span className="block text-xs text-danger">{t("hr.balance.unpriced", { n: l.unpriced })}</span> : null}</> },
            { key: "x", header: t("hr.balance.expenses"), className: "text-right whitespace-nowrap", render: (l) => money(l.expenses.toString(), l.ccy) },
          ]} />
        </section>
      )}

      <section id="rh-notes" className="scroll-mt-4">
        <h2 className="mb-2 text-sm font-semibold">{t("finance.expenses.title")}</h2>
        {expenses.length === 0 ? <p className="text-sm text-muted">{t("finance.expenses.empty")}</p> : (
          <DataTable rows={expenses as unknown as R[]} rowKey={(e) => String(e.id)} columns={[
            { key: "d", header: t("fields.spent_on"), className: "whitespace-nowrap", render: (e) => d(e.spent_on) },
            { key: "l", header: t("fields.label"), render: (e) => <>{String(e.label)}<span className="block text-xs text-muted">{String(e.project_code)} · {t(`enums.expenseCategory.${e.category}`)}</span></> },
            { key: "a", header: t("fields.amount_ttc"), className: "text-right whitespace-nowrap", render: (e) => money(e.amount_ttc, String(e.currency)) },
            { key: "s", header: t("fields.status"), render: (e) => <StatusBadge kind="expenseStatus" value={String(e.status)} /> },
          ]} />
        )}
      </section>
    </>
  );
}
