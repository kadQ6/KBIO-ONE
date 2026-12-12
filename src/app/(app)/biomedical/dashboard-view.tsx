import Link from "next/link";
import { getFormatter, getTimeZone, getTranslations } from "next-intl/server";
import { Chip, FocusItem, MiniBars, Panel, Segments, StatTile, type FocusKind } from "@/components/today/dashboard";
import { HBars, LabeledBars } from "@/components/biomedical/bio-dashboard";
import { can, type Role } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { EQUIPMENT_STATUSES, INTERVENTION_TYPES } from "@/lib/domain/biomedical";
import { addDays, lastMonths, monthBounds, weekStart } from "@/lib/domain/today";
import { isoDay } from "@/lib/utils";

/** Couleur d'état d'équipement (toujours accompagnée du libellé). */
const STATUS_CLASS: Record<string, string> = {
  en_service: "bg-ok", en_maintenance: "bg-warn", en_panne: "bg-danger", en_stock: "bg-info", hors_service: "bg-muted", reforme: "bg-surface-2",
};

/**
 * Tableau de bord Biomédical (vue par défaut) : parc, préventif, interventions, autorisations ; « À faire maintenant » ;
 * échéancier préventif 8 semaines ; interventions par type ; bases GMAO. Données réelles, lecture seule.
 */
export async function BioDashboard({ role, scope = {} }: { role: Role; scope?: { entity?: string | null; country?: string | null; project?: string | null } }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const timeZone = await getTimeZone();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const ws = weekStart(today);
  const mb = monthBounds(today);
  const months = lastMonths(today, 6);
  const canValidate = can(role, "biomedical.validate");

  const data = await dbAsCurrentUser(async (tx) => {
    // Périmètre (entité, pays, projet) et projets archivés exclus, comme les autres tableaux de bord.
    // Sans périmètre, les équipements / interventions sans projet restent comptés.
    const scoped = Boolean(scope.entity || scope.country || scope.project);
    const projIds = tx`SELECT p.id FROM projects p WHERE p.archived_at IS NULL AND ${scope.entity ? tx`p.legal_entity_id = ${scope.entity}` : tx`true`}
      AND ${scope.country ? tx`p.country = ${scope.country}` : tx`true`} AND ${scope.project ? tx`p.id = ${scope.project}` : tx`true`}`;
    const inP = (col: string) => scoped ? tx`${tx(col)} IN (${projIds})` : tx`(${tx(col)} IS NULL OR ${tx(col)} IN (${projIds}))`;
    // CTE matérialisées : les contrôles RLS (project_ok) sont évalués une fois par ligne filtrée, pas par couple de jointure
    const [eqStatus, [mnt], weeks, [itv], itvByType, itvMonths, suspended, toValidate, plansLate, [stock], stockLow, down, [resv], bases] = await Promise.all([
      tx`SELECT status, count(*)::int AS n FROM equipment WHERE archived_at IS NULL AND ${inP("project_id")} GROUP BY status`,
      tx`WITH e AS MATERIALIZED (SELECT id FROM equipment WHERE archived_at IS NULL AND ${inP("project_id")})
         SELECT count(*) FILTER (WHERE mp.next_due_on < ${today}::date)::int AS late,
                count(*) FILTER (WHERE mp.next_due_on >= ${today}::date AND mp.next_due_on <= ${addDays(today, 30)}::date)::int AS soon,
                count(*)::int AS total
         FROM maintenance_plans mp JOIN e ON e.id = mp.equipment_id WHERE mp.active`,
      tx`WITH e AS MATERIALIZED (SELECT id FROM equipment WHERE archived_at IS NULL AND ${inP("project_id")})
         SELECT ((mp.next_due_on - ${ws}::date) / 7)::int AS w, count(*)::int AS n
         FROM maintenance_plans mp JOIN e ON e.id = mp.equipment_id
         WHERE mp.active AND mp.next_due_on >= ${ws}::date AND mp.next_due_on < ${addDays(ws, 56)}::date GROUP BY 1`,
      tx`WITH i AS MATERIALIZED (SELECT status, authorization_status, started_on FROM interventions WHERE status <> 'annulee' AND ${inP("project_id")})
         SELECT count(*) FILTER (WHERE status = 'brouillon')::int AS open, count(*) FILTER (WHERE status = 'terminee')::int AS done,
                count(*) FILTER (WHERE authorization_status = 'suspendue')::int AS suspended,
                count(*) FILTER (WHERE started_on >= ${mb.monthStart}::date)::int AS this_month FROM i`,
      tx`WITH i AS MATERIALIZED (SELECT types, started_on FROM interventions WHERE status <> 'annulee' AND started_on >= ${mb.sixStart}::date AND ${inP("project_id")})
         SELECT to_char(started_on, 'YYYY-MM') AS month, unnest(types) AS type, count(*)::int AS n FROM i GROUP BY 1, 2`,
      tx`WITH i AS MATERIALIZED (SELECT started_on FROM interventions WHERE status <> 'annulee' AND started_on >= ${mb.sixStart}::date AND ${inP("project_id")})
         SELECT to_char(started_on, 'YYYY-MM') AS month, count(*)::int AS n FROM i GROUP BY 1`,
      tx`SELECT i.id, i.code, i.title, r.title AS reason FROM interventions i LEFT JOIN reservations r ON r.id = i.suspended_reservation_id
         WHERE i.authorization_status = 'suspendue' AND ${inP("i.project_id")} ORDER BY i.suspended_at DESC LIMIT 5`,
      canValidate ? tx`SELECT i.id, i.code, i.title FROM interventions i
         WHERE i.status = 'terminee' AND app.project_manage_ok(i.tenant_id, i.project_id) AND ${inP("i.project_id")} ORDER BY i.updated_at LIMIT 5` : Promise.resolve([]),
      tx`WITH e AS MATERIALIZED (SELECT id, code FROM equipment WHERE archived_at IS NULL AND ${inP("project_id")})
         SELECT mp.id, mp.label, mp.next_due_on, e.id AS equipment_id, e.code FROM maintenance_plans mp JOIN e ON e.id = mp.equipment_id
         WHERE mp.active AND mp.next_due_on < ${today}::date ORDER BY mp.next_due_on LIMIT 5`,
      tx`SELECT count(*)::int AS n FROM (SELECT p.min_qty, coalesce((SELECT sum(quantity) FROM stock_movements sm WHERE sm.part_id = p.id), 0) AS level
         FROM parts p WHERE p.archived_at IS NULL AND p.min_qty > 0) x WHERE level <= min_qty`,
      tx`SELECT * FROM (SELECT p.id, p.reference, p.designation, p.min_qty, p.unit,
           coalesce((SELECT sum(quantity) FROM stock_movements sm WHERE sm.part_id = p.id), 0) AS level
         FROM parts p WHERE p.archived_at IS NULL AND p.min_qty > 0) x WHERE level <= min_qty ORDER BY reference LIMIT 3`,
      tx`SELECT id, code, designation, criticality FROM equipment WHERE archived_at IS NULL AND status = 'en_panne' AND ${inP("project_id")}
         ORDER BY (criticality = 'vitale') DESC, (criticality = 'haute') DESC, code LIMIT 5`,
      tx`WITH r AS MATERIALIZED (SELECT id FROM reservations WHERE status <> 'levee' AND is_blocking AND project_id IN (${projIds})) SELECT count(*)::int AS n FROM r`,
      tx`WITH e AS MATERIALIZED (SELECT project_id, status FROM equipment WHERE archived_at IS NULL AND project_id IN (${projIds})),
              agg AS (SELECT project_id, count(*)::int AS n_eq, count(*) FILTER (WHERE status = 'en_panne')::int AS n_down FROM e GROUP BY project_id)
         SELECT p.id, p.code, p.title, agg.n_eq, agg.n_down FROM agg JOIN projects p ON p.id = agg.project_id
         WHERE p.archived_at IS NULL ORDER BY agg.n_down DESC, agg.n_eq DESC, p.code LIMIT 6`,
    ]);
    return { eqStatus, mnt, weeks, itv, itvByType, itvMonths, suspended, toValidate, plansLate, stock, stockLow, down, resv, bases };
  });

  const d = (v: unknown) => fmt.dateTime(new Date(`${isoDay(v)}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const eqCount = (s: string) => Number(data.eqStatus.find((r) => r.status === s)?.n ?? 0);
  const eqTotal = data.eqStatus.reduce((s, r) => s + Number(r.n), 0);
  const nDown = eqCount("en_panne");
  const late = Number(data.mnt?.late ?? 0), soon = Number(data.mnt?.soon ?? 0);
  const open = Number(data.itv?.open ?? 0), done = Number(data.itv?.done ?? 0), suspendedN = Number(data.itv?.suspended ?? 0), thisMonth = Number(data.itv?.this_month ?? 0);
  const blocking = Number(data.resv?.n ?? 0);
  const stockLowN = Number(data.stock?.n ?? 0);
  const monthName = (ym: string, style: "long" | "short") => fmt.dateTime(new Date(`${ym}-15T12:00:00Z`), { month: style, timeZone: "UTC" });
  const itvMonth = (m: string) => Number(data.itvMonths.find((r) => r.month === m)?.n ?? 0);

  type Focus = { key: string; kind: FocusKind; title: string; sub?: string; href: string; cta: string };
  const focus: Focus[] = [
    ...data.suspended.map((i) => ({ key: `au-${i.id}`, kind: "authorization" as const, title: String(i.title), href: `/biomedical/interventions/${i.id}`,
      cta: t("biomedicalDash.cta.handle"), sub: [i.code, i.reason ? t("today.reason.suspended", { reason: String(i.reason) }) : t("today.decisionKind.authorization")].filter(Boolean).join(" · ") })),
    ...data.down.filter((e) => e.criticality === "vitale" || e.criticality === "haute").map((e) => ({ key: `dn-${e.id}`, kind: "risk" as const, title: String(e.designation),
      href: `/biomedical/equipment/${e.id}`, cta: t("common.open"), sub: `${e.code} · ${t("enums.equipmentStatus.en_panne")} · ${t(`enums.criticality.${e.criticality}`)}` })),
    ...data.toValidate.map((i) => ({ key: `iv-${i.id}`, kind: "intervention" as const, title: String(i.title), href: `/biomedical/interventions/${i.id}`,
      cta: t("biomedicalDash.cta.validate"), sub: `${i.code} · ${t("today.decisionKind.intervention")}` })),
    ...data.plansLate.map((m) => ({ key: `p-${m.id}`, kind: "maintenance" as const, title: String(m.label), href: `/biomedical/equipment/${m.equipment_id}`,
      cta: t("biomedicalDash.cta.plan"), sub: `${m.code} · ${t("biomedicalDash.lateSince", { date: d(m.next_due_on) })}` })),
    ...data.stockLow.map((p) => ({ key: `s-${p.id}`, kind: "maintenance" as const, title: `${p.reference} · ${p.designation}`, href: "/biomedical?view=stock",
      cta: t("biomedicalDash.cta.restock"), sub: t("biomedicalDash.stockLine", { level: fmt.number(Number(p.level)), min: fmt.number(Number(p.min_qty)), unit: String(p.unit ?? "") }) })),
  ].slice(0, 5);

  const weekPoints = Array.from({ length: 8 }, (_, w) => {
    const start = addDays(ws, w * 7);
    const n = Number(data.weeks.find((r) => Number(r.w) === w)?.n ?? 0);
    const lbl = w === 0 ? t("biomedicalDash.thisWeek") : fmt.dateTime(new Date(`${start}T12:00:00Z`), { day: "numeric", month: "short", timeZone: "UTC" });
    return { key: start, label: lbl, value: n, title: t("biomedicalDash.weekTitle", { week: lbl, n }) };
  });
  const typeRows = INTERVENTION_TYPES.map((ty) => {
    const n = data.itvByType.filter((r) => r.type === ty).reduce((s, r) => s + Number(r.n), 0);
    return { key: ty, label: t(`enums.interventionType.${ty}`), value: n, title: `${t(`enums.interventionType.${ty}`)} : ${n}` };
  });

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("biomedicalDash.parc")} value={fmt.number(eqTotal)} href="/biomedical?view=parc"
          sub={nDown > 0 ? t("biomedicalDash.parcDown", { n: nDown }) : t("biomedicalDash.parcSub")}>
          <Segments label={t("biomedicalDash.parcChart", { list: EQUIPMENT_STATUSES.map((s) => `${t(`enums.equipmentStatus.${s}`)} ${eqCount(s)}`).join(", ") })}
            parts={EQUIPMENT_STATUSES.map((s) => ({ key: s, value: eqCount(s), className: STATUS_CLASS[s] ?? "bg-muted", title: `${t(`enums.equipmentStatus.${s}`)} : ${eqCount(s)}` }))} />
          <p className="mt-1.5 flex flex-wrap gap-x-3 text-xs text-muted">
            {(["en_service", "en_maintenance", "en_panne"] as const).map((s) => <span key={s}><span className="font-semibold text-fg">{eqCount(s)}</span> {t(`enums.equipmentStatus.${s}`).toLowerCase()}</span>)}
          </p>
        </StatTile>

        <StatTile label={t("biomedicalDash.preventive")} value={String(late)} href="/biomedical?view=maintenance"
          sub={t("biomedicalDash.preventiveSub", { soon })} trend={late > 0 ? { text: t("biomedicalDash.toCatchUp"), tone: "danger" } : null}>
          <Segments label={t("biomedicalDash.preventiveChart", { late, soon, total: Number(data.mnt?.total ?? 0) })} parts={[
            { key: "late", value: late, className: "bg-danger", title: `${t("bio.maintenance.overdue")} : ${late}` },
            { key: "soon", value: soon, className: "bg-warn", title: `${t("bio.maintenance.soon")} : ${soon}` },
            { key: "ok", value: Math.max(0, Number(data.mnt?.total ?? 0) - late - soon), className: "bg-ok", title: `${t("bio.maintenance.ok")} : ${Math.max(0, Number(data.mnt?.total ?? 0) - late - soon)}` },
          ]} />
        </StatTile>

        <StatTile label={t("biomedicalDash.interventions")} value={String(open)} href="/biomedical?view=interventions"
          sub={t("biomedicalDash.interventionsSub", { done, month: thisMonth })}>
          <MiniBars label={t("biomedicalDash.interventionsChart")}
            points={months.map((m) => ({ key: m, label: monthName(m, "short"), value: itvMonth(m), title: `${monthName(m, "long")} : ${itvMonth(m)}` }))} />
        </StatTile>

        <StatTile label={t("biomedicalDash.authorizations")} value={String(suspendedN)} href="/biomedical?view=qualification"
          sub={t("biomedicalDash.authorizationsSub", { n: blocking })}
          trend={suspendedN + blocking === 0 ? { text: t("biomedicalDash.allClear"), tone: "ok" } : null} />
      </div>

      <div className="mb-4 grid gap-4 lg:grid-cols-5">
        <Panel id="bio-focus" title={t("biomedicalDash.focus")} className="lg:col-span-3">
          {focus.length === 0 ? (
            <div className="flex items-center gap-3 rounded-xl bg-ok/10 p-4 text-ok"><span className="text-2xl" aria-hidden>✓</span>
              <p className="font-medium">{t("biomedicalDash.focusEmpty")}</p></div>
          ) : (
            <ol className="space-y-2">
              {focus.map((f) => <FocusItem key={f.key} kind={f.kind} title={f.title} sub={f.sub} href={f.href} cta={f.cta} />)}
            </ol>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            {late > 0 && <Chip href="/biomedical?view=maintenance" label={t("biomedicalDash.chipLate")} count={late} tone="danger" />}
            {done > 0 && <Chip href="/biomedical?view=interventions&status=terminee" label={t("biomedicalDash.chipToValidate")} count={done} tone="warn" />}
            {stockLowN > 0 && <Chip href="/biomedical?view=stock" label={t("biomedicalDash.chipStock")} count={stockLowN} tone="warn" />}
            {nDown > 0 && <Chip href="/biomedical?view=parc&status=en_panne" label={t("biomedicalDash.chipDown")} count={nDown} tone="danger" />}
          </div>
        </Panel>

        <Panel id="bio-bases" title={t("biomedicalDash.bases")} className="lg:col-span-2" link={{ href: "/biomedical?view=bases", label: t("common.seeAll") }}>
          {data.bases.length === 0 ? <p className="text-sm text-muted">{t("gmao.noBases")}</p> : (
            <ul className="divide-y divide-border text-sm">
              {data.bases.map((b) => (
                <li key={String(b.id)} className="flex items-center gap-2 py-2">
                  <Link href={`/biomedical/bases/${b.id}`} className="min-w-0 flex-1 truncate text-fg hover:underline">
                    <span className="font-mono text-xs text-muted">{String(b.code)}</span> {String(b.title)}</Link>
                  <span className="shrink-0 tabular-nums text-muted">{t("biomedicalDash.nEquipment", { n: Number(b.n_eq) })}</span>
                  {Number(b.n_down) > 0 && <span className="shrink-0 rounded-full bg-danger/10 px-2 text-xs font-semibold text-danger">{t("biomedicalDash.nDown", { n: Number(b.n_down) })}</span>}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        <Panel id="bio-echeancier" title={t("biomedicalDash.schedule")} className="lg:col-span-3" link={{ href: "/biomedical?view=maintenance", label: t("common.seeAll") }}>
          <LabeledBars label={t("biomedicalDash.scheduleChart")} points={weekPoints} highlightFirst />
          {late > 0 && <p className="mt-2 text-sm text-danger">{t("biomedicalDash.scheduleLate", { n: late })}</p>}
        </Panel>
        <Panel id="bio-types" title={t("biomedicalDash.byType")} className="lg:col-span-2" link={{ href: "/biomedical?view=interventions", label: t("common.seeAll") }}>
          <HBars label={t("biomedicalDash.byTypeChart")} rows={typeRows} />
          <p className="mt-2 text-xs text-muted">{t("biomedicalDash.byTypeHint")}</p>
        </Panel>
      </div>
    </>
  );
}
