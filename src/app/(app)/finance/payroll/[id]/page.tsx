import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { DeleteRow, PrefillPayrollLines } from "@/components/finance/finance-client";
import { DataTable } from "@/components/list/data-table";
import { CreateRecordButton, EditRecordTrigger } from "@/components/records/record-panel";
import { StatTile, Panel } from "@/components/today/dashboard";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { D } from "@/lib/domain/money";
import { splitPayrollByProject } from "@/lib/domain/payroll";
import { loadOptions } from "@/lib/queries/options";

export const metadata = { title: "Paie" };
type R = Record<string, unknown>;

/**
 * Versement de paie détaillé (2026-12-09) : une ligne par salarié (brut, charges, autres, coût employeur, net versé),
 * préremplissage depuis les coûts RH, répartition du coût par projet selon les affectations du mois, paiements du versement.
 * Données sensibles : admin, direction, finance (RLS app.hr_admin).
 */
export default async function PayrollRunPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePage("hr.costs");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const t = await getTranslations();
  const fmt = await getFormatter();
  const canEdit = can(user.role, "finance.edit");
  const data = await dbAsCurrentUser(async (tx) => {
    const [run] = await tx`SELECT r.*, r.period::text AS period_iso, le.code AS entity_code, le.name AS entity_name,
        (SELECT coalesce(sum(amount), 0)::text FROM payroll_payments WHERE run_id = r.id) AS paid
      FROM payroll_runs r JOIN legal_entities le ON le.id = r.legal_entity_id WHERE r.id = ${id}`;
    if (!run) return null;
    const lines = await tx`SELECT l.*, p.full_name, p.job_title FROM payroll_lines l JOIN hr_people p ON p.id = l.person_id
      WHERE l.run_id = ${id} ORDER BY p.full_name`;
    const allocs = await tx`SELECT a.person_id, a.month::text AS month, a.project_id, a.percent::text AS percent, pr.code, pr.title
      FROM hr_allocations a JOIN projects pr ON pr.id = a.project_id
      WHERE a.month = ${run.period_iso}::date AND a.person_id IN (SELECT person_id FROM payroll_lines WHERE run_id = ${id})`;
    const payments = await tx`SELECT id, paid_on::text AS paid_on, amount::text AS amount, reference FROM payroll_payments WHERE run_id = ${id} ORDER BY paid_on`;
    const options = await loadOptions(tx, ["employees"], { entityId: String(run.legal_entity_id) });
    return { run, lines, allocs, payments, options };
  });
  if (!data) notFound();
  const { run, lines, allocs } = data;
  const ccy = String(run.currency);
  const money = (v: unknown) => fmt.number(Number(v), { style: "currency", currency: ccy });
  const month = fmt.dateTime(new Date(`${run.period_iso}T12:00:00Z`), { month: "long", year: "numeric", timeZone: "UTC" });
  const cost = lines.reduce((a, l) => a.plus(String(l.total_cost)), D(0));
  const net = lines.reduce((a, l) => a.plus(String(l.net_pay ?? 0)), D(0));
  const charges = lines.reduce((a, l) => a.plus(String(l.employer_charges)), D(0));
  const withNet = lines.filter((l) => l.net_pay !== null).length;
  const open = D(String(run.amount)).minus(String(run.paid));
  const shares = splitPayrollByProject(
    lines.map((l) => ({ personId: String(l.person_id), month: String(run.period_iso), currency: ccy, cost: String(l.total_cost) })),
    allocs.map((a) => ({ personId: String(a.person_id), month: String(a.month), projectId: String(a.project_id), percent: String(a.percent) })));
  const project = new Map(allocs.map((a) => [String(a.project_id), { code: String(a.code), title: String(a.title) }]));
  const byProject = new Map<string, number>();
  for (const s of shares) byProject.set(s.projectId ?? "", (byProject.get(s.projectId ?? "") ?? 0) + s.amount.toNumber());
  const projectRows = [...byProject].sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...projectRows.map(([, v]) => v));
  const ctx = { run_id: id };

  return (
    <>
      <nav className="mb-1 text-xs text-muted">
        <Link href="/finance?view=paie" className="hover:underline">{t("nav.finance")} — {t("finance.payroll.title")}</Link> / {String(run.reference)}
      </nav>
      <PageHeader title={t("finance.payroll.lines.title", { month, entity: String(run.entity_code) })}
        description={[run.reference, run.label].filter(Boolean).join(" · ")}
        actions={canEdit ? <span className="inline-flex flex-wrap gap-2">
          <PrefillPayrollLines runId={id} />
          <CreateRecordButton kind="payrollLine" title={t("finance.payroll.lines.add")} label={t("finance.payroll.lines.add")} context={ctx} options={data.options} />
        </span> : null} />

      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("finance.payroll.lines.cost")} value={money(cost.toNumber())} sub={t("finance.payroll.lines.costSub", { n: lines.length, charges: money(charges.toNumber()) })} />
        <StatTile label={t("finance.payroll.lines.net")} value={withNet ? money(net.toNumber()) : "—"} sub={t("finance.payroll.lines.netSub", { n: withNet, total: lines.length })} />
        <StatTile label={t("finance.payroll.lines.amount")} value={money(run.amount)} sub={t("finance.payroll.lines.amountSub")}
          trend={withNet === lines.length && lines.length > 0 && !net.plus(charges).minus(String(run.amount)).abs().lte(1)
            ? { text: t("finance.payroll.lines.gap", { gap: money(net.plus(charges).minus(String(run.amount)).toNumber()) }), tone: "warn" } : null} />
        <StatTile label={t("finance.payroll.open")} value={money(open.toNumber())}
          sub={data.payments.length ? data.payments.map((p) => `${fmt.dateTime(new Date(`${p.paid_on}T12:00:00Z`), { dateStyle: "short", timeZone: "UTC" })} · ${money(p.amount)}`).join(" ; ") : t("finance.payroll.lines.noPayment")}
          trend={open.lte(0) ? { text: t("finance.payroll.lines.settled"), tone: "ok" } : null} />
      </div>

      {lines.length === 0 && <Alert tone="info" className="mb-4">{t("finance.payroll.lines.emptyHint")}</Alert>}

      <div className="grid gap-4 lg:grid-cols-5">
        <section className="lg:col-span-3">
          <h2 className="mb-2 text-sm font-semibold">{t("finance.payroll.lines.byPerson")}</h2>
          {lines.length === 0 ? <EmptyState title={t("finance.payroll.lines.empty")} /> : (
            <DataTable rows={lines as R[]} rowKey={(l) => String(l.id)} columns={[
              { key: "p", header: t("finance.payroll.lines.person"), render: (l) => <>
                {canEdit ? <EditRecordTrigger kind="payrollLine" title={String(l.full_name)} initial={l} context={ctx} options={data.options}>{String(l.full_name)}</EditRecordTrigger>
                  : <Link href={`/resources/hr/${l.person_id}`} className="hover:underline">{String(l.full_name)}</Link>}
                <span className="block text-xs text-muted">{[l.job_title, ...shares.filter((s) => s.personId === l.person_id).map((s) =>
                  `${s.projectId ? project.get(s.projectId)?.code : t("finance.payroll.offProject")} ${money(s.amount.toNumber())}`)].filter(Boolean).join(" · ")}</span></> },
              { key: "g", header: t("finance.payroll.lines.gross"), className: "text-right whitespace-nowrap", hideOnMobile: true, render: (l) => money(l.gross_salary) },
              { key: "c", header: t("finance.payroll.lines.charges"), className: "text-right whitespace-nowrap", hideOnMobile: true, render: (l) => money(l.employer_charges) },
              { key: "o", header: t("finance.payroll.lines.other"), className: "text-right whitespace-nowrap", hideOnMobile: true, render: (l) => money(l.other_costs) },
              { key: "t", header: t("finance.payroll.lines.total"), className: "text-right whitespace-nowrap font-medium", render: (l) => money(l.total_cost) },
              { key: "n", header: t("finance.payroll.lines.netCol"), className: "text-right whitespace-nowrap", render: (l) => l.net_pay === null ? "—" : money(l.net_pay) },
              ...(canEdit ? [{ key: "x", header: "", className: "text-right", render: (l: R) => <DeleteRow kind="payrollLine" id={String(l.id)} /> }] : []),
            ]} />
          )}
        </section>
        <Panel id="paie-projets" title={t("finance.payroll.lines.byProject")} className="lg:col-span-2">
          {projectRows.length === 0 ? <p className="text-sm text-muted">{t("finance.payroll.lines.noSplit")}</p> : (
            <ul className="space-y-2 text-xs">
              {projectRows.map(([pid, v]) => (
                <li key={pid || "hors"}>
                  <div className="mb-0.5 flex justify-between gap-2">
                    {pid ? <Link href={`/projects/${pid}?tab=finances`} className="truncate hover:underline">{project.get(pid)?.code} — {project.get(pid)?.title}</Link>
                      : <span className="text-muted">{t("finance.payroll.offProject")}</span>}
                    <span className="whitespace-nowrap font-medium">{money(v)}</span>
                  </div>
                  <div className="h-2.5 rounded-r bg-surface-2"><div className={pid ? "h-2.5 rounded-r bg-accent" : "h-2.5 rounded-r bg-muted/40"} style={{ width: `${Math.round((v / max) * 100)}%` }} /></div>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-muted">{t("finance.payroll.lines.splitHint")}</p>
        </Panel>
      </div>
    </>
  );
}
