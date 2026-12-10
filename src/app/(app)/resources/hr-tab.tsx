import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { AllocationForm } from "@/components/hr/hr-client";
import { DataTable } from "@/components/list/data-table";
import { ArchiveToggle } from "@/components/records/archive-toggle";
import { CreateRecordButton } from "@/components/records/record-panel";
import { Badge, EmptyState } from "@/components/ui/feedback";
import type { Tx } from "@/lib/db";
import { D, type Decimal } from "@/lib/domain/money";
import { monthAvailability } from "@/lib/domain/hr";
import { loadHrBalance, loadMissions, loadPeople } from "@/lib/queries/hr";
import { StatusBadge } from "@/components/status-badges";
import { loadOptions } from "@/lib/queries/options";
import { serverToday } from "@/lib/time/server";

type R = Record<string, unknown>;

export async function loadHrTab(tx: Tx, o: { archived: boolean; q: string | null; month: string; from: string; to: string; costs: boolean }) {
  const people = await loadPeople(tx, o);
  const balance = o.costs ? await loadHrBalance(tx, o.from, o.to) : [];
  const options = await loadOptions(tx, ["entities", "organizations", "users", "projects", "hrPeople"]);
  const missions = await loadMissions(tx, (await serverToday()));
  return { people, balance, options, missions };
}

/** Onglet RH : personnes affectées aux projets, charge du mois, bilan coûts par projet (rôles habilités). */
export async function HrTab({ data, month, from, to, costs, archived, q }: {
  data: Awaited<ReturnType<typeof loadHrTab>>; month: string; from: string; to: string; costs: boolean; archived: boolean; q?: string;
}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const money = (v: unknown, ccy: string) => fmt.number(Number(v), { style: "currency", currency: ccy });
  const d = (v: unknown) => fmt.dateTime(new Date(String(v)), { day: "numeric", month: "short" });
  type Span = { start_on: string; end_on: string; status?: string; destination?: string; kind?: string };
  const rows = data.people as unknown as R[];
  const byProject = new Map<string, R[]>();
  for (const b of data.balance as unknown as R[]) byProject.set(String(b.project_id), [...(byProject.get(String(b.project_id)) ?? []), b]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <form className="flex flex-wrap items-end gap-2 text-xs" action="/resources">
          <input type="hidden" name="tab" value="hr" />
          <label className="flex flex-col">{t("hr.search")}
            <input type="search" name="q" defaultValue={q ?? ""} className="h-8 w-48 rounded-md border border-border bg-surface px-2 text-sm" /></label>
          <label className="flex flex-col">{t("hr.month")}
            <input type="month" name="month" defaultValue={month.slice(0, 7)} className="h-8 rounded-md border border-border bg-surface px-2 text-sm" /></label>
          {costs && <>
            <label className="flex flex-col">{t("hr.balance.from")}
              <input type="month" name="from" defaultValue={from.slice(0, 7)} className="h-8 rounded-md border border-border bg-surface px-2 text-sm" /></label>
            <label className="flex flex-col">{t("hr.balance.to")}
              <input type="month" name="to" defaultValue={to.slice(0, 7)} className="h-8 rounded-md border border-border bg-surface px-2 text-sm" /></label>
          </>}
          <label className="flex items-center gap-1 pb-2"><input type="checkbox" name="archived" value="1" defaultChecked={archived} />{t("common.archived")}</label>
          <button type="submit" className="h-8 rounded-md border border-border px-3 text-sm hover:bg-surface-2">{t("common.apply")}</button>
        </form>
        <div className="flex flex-wrap gap-2">
          {costs && <CreateRecordButton kind="hrPerson" title={t("hr.newPerson")} label={t("hr.newPerson")} size="sm" options={data.options} />}
        </div>
      </div>
      <AllocationForm people={data.options.hrPeople ?? []} projects={data.options.projects ?? []} month={month} />

      <section>
        <h2 className="mb-2 text-sm font-semibold">{t("hr.people")}</h2>
        {rows.length === 0 ? <EmptyState title={t("hr.empty")} /> : (
          <DataTable rows={rows} rowKey={(r) => String(r.id)} columns={[
            { key: "n", header: t("fields.full_name"), render: (r) => <Link href={`/resources/hr/${r.id}`} className="font-medium text-accent hover:underline">{String(r.full_name)}
              <span className="block text-xs font-normal text-muted">{String(r.job_title ?? "")}</span></Link> },
            { key: "e", header: t("hr.employer"), render: (r) => <>{String(r.entity_code ? `${r.entity_code} — ${r.entity_name}` : r.org_name ?? "—")}
              {r.employer_org_id ? <Badge tone="info">{t("hr.external")}</Badge> : null}</> },
            { key: "c", header: t("fields.contract_type"), hideOnMobile: true, render: (r) => t(`enums.hrContractType.${r.contract_type}`) },
            { key: "s", header: t("fields.skills"), hideOnMobile: true, render: (r) => <span className="flex flex-wrap gap-1">{(r.skills as string[]).map((k) => <Badge key={k}>{k}</Badge>)}</span> },
            { key: "l", header: t("hr.load"), render: (r) => {
              const load = Number(r.month_load);
              return <span className={load > 100 ? "text-danger" : load === 0 ? "text-muted" : undefined}>{fmt.number(load)} %
                {r.month_projects ? <span className="block text-xs text-muted">{String(r.month_projects)}</span> : null}</span>;
            } },
            { key: "av", header: t("hr.availability"), render: (r) => {
              const abs = r.absences as Span[], mis = r.missions as Span[];
              const a = monthAvailability(month, abs, mis.map((m) => ({ ...m, status: m.status ?? "prevue" })), String(r.month_load));
              return <span className="text-xs">
                {a.absent > 0 && <span className="block">{t("hr.absentDays", { n: a.absent })} ({abs.map((x) => `${d(x.start_on)}–${d(x.end_on)}`).join(", ")})</span>}
                {mis.map((m, i) => <span key={i} className="block">✈ {m.destination} {d(m.start_on)}–{d(m.end_on)}</span>)}
                {a.absent === 0 && mis.length === 0 && <span className="text-muted">{t("hr.freePct", { n: a.free.toNumber() })}</span>}
              </span>;
            } },
            ...(costs ? [{ key: "m", header: t("hr.monthlyCost"), className: "whitespace-nowrap text-right", render: (r: R) => {
              const c = r.cost as { currency: string; total: string } | null;
              return c ? money(c.total, c.currency) : <span className="text-xs text-danger">{t("hr.noCost")}</span>;
            } }, { key: "a", header: "", className: "text-right", render: (r: R) => <ArchiveToggle kind="hrPerson" id={String(r.id)} archived={!!r.archived_at} /> }] : []),
          ]} />
        )}
      </section>

      <section>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("hr.missions.title")}</h2>
          <CreateRecordButton kind="hrMission" title={t("hr.missions.new")} label={t("hr.missions.new")} size="sm" variant="outline" options={data.options} />
        </div>
        {data.missions.length === 0 ? <p className="text-sm text-muted">{t("hr.missions.empty")}</p> : (
          <DataTable rows={data.missions as unknown as R[]} rowKey={(m) => String(m.id)} columns={[
            { key: "d", header: t("hr.missions.dates"), className: "whitespace-nowrap", render: (m) => `${d(m.start_on)} → ${d(m.end_on)}` },
            { key: "p", header: t("fields.full_name"), render: (m) => <Link href={`/resources/hr/${m.person_id}`} className="text-accent hover:underline">{String(m.full_name)}</Link> },
            { key: "w", header: t("fields.destination"), render: (m) => <>{String(m.destination)}{m.country ? ` (${m.country})` : ""}
              <span className="block text-xs text-muted">{[m.project_code, m.purpose].filter(Boolean).join(" · ")}</span></> },
            { key: "s", header: t("fields.status"), render: (m) => <StatusBadge kind="hrMissionStatus" value={String(m.status)} /> },
          ]} />
        )}
      </section>

      {costs && (
        <section>
          <h2 className="mb-1 text-sm font-semibold">{t("hr.balance.title")}</h2>
          <p className="mb-2 text-xs text-muted">{t("hr.balance.hint")}</p>
          {byProject.size === 0 ? <p className="text-sm text-muted">{t("hr.balance.empty")}</p> : [...byProject.values()].map((lines) => {
            const p = lines[0]!;
            const ccy = String(p.project_currency);
            const totals = new Map<string, Decimal>();
            for (const l of lines) if (l.currency) totals.set(String(l.currency), (totals.get(String(l.currency)) ?? D(0)).plus(String(l.cost)));
            const exp = lines.reduce((a, l) => a.plus(String(l.expenses)), D(0));
            return (
              <div key={String(p.project_id)} className="mb-4">
                <h3 className="mb-1 text-sm"><Link href={`/projects/${p.project_id}?tab=finances`} className="font-medium text-accent hover:underline">{String(p.project_code)}</Link> — {String(p.project_title)}</h3>
                <DataTable rows={lines} rowKey={(l) => `${l.person_id}-${l.currency}`} columns={[
                  { key: "p", header: t("fields.full_name"), render: (l) => <>{String(l.full_name)}{l.count_in_finance ? null : <span className="ml-1 text-xs text-muted">({t("hr.notCounted")})</span>}</> },
                  { key: "f", header: t("hr.balance.fte"), className: "text-right", render: (l) => fmt.number(Number(l.fte_months)) },
                  { key: "c", header: t("hr.balance.cost"), className: "whitespace-nowrap text-right", render: (l) => <>{l.currency ? money(l.cost, String(l.currency)) : "—"}
                    {Number(l.unpriced) > 0 ? <span className="block text-xs text-danger">{t("hr.balance.unpriced", { n: Number(l.unpriced) })}</span> : null}</> },
                  { key: "x", header: t("hr.balance.expenses"), className: "whitespace-nowrap text-right", render: (l) => money(l.expenses, ccy) },
                ]} />
                <p className="mt-1 text-right text-xs">{t("hr.balance.total")} : <strong>{[...totals].map(([c, v]) => money(v.toString(), c)).join(" + ") || "—"}</strong>
                  {" · "}{t("hr.balance.expenses")} : <strong>{money(exp.toString(), ccy)}</strong></p>
              </div>
            );
          })}
        </section>
      )}
    </div>
  );
}
