import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { Legend, MiniBars, Panel, Segments, StatTile } from "@/components/today/dashboard";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { addDays, trendPct, weekStart } from "@/lib/domain/today";
import { serverToday } from "@/lib/time/server";

const KINDS = ["piece", "pv", "lien"] as const;
/** Une teinte (accent) par niveau, du plus foncé (pièces) au plus clair (liens). */
const KIND_CLASS: Record<(typeof KINDS)[number], string> = { piece: "bg-accent", pv: "bg-accent/60", lien: "bg-accent/30" };

/**
 * Ressources › Documents — tableau de bord (2026-12-08) : pièces reçues rattachées, PV d'intervention et liens externes des projets
 * visibles (RLS) ; ajouts sur 30 jours (histogramme 8 semaines), éléments Inbox en attente de rattachement, répartition par type et par projet.
 */
export async function DocumentsDashboard({ inbox }: { inbox: boolean }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const today = await serverToday();
  const d30 = addDays(today, -29), d60 = addDays(today, -59);
  const w0 = weekStart(today);
  const weeks = Array.from({ length: 8 }, (_, k) => addDays(w0, -7 * (7 - k)));

  const data = await dbAsCurrentUser(async (tx, u) => {
    const docs = await tx`SELECT kind, (at AT TIME ZONE 'UTC')::date::text AS day, project_id, code FROM (
        SELECT 'piece' AS kind, i.received_at AS at, p.id AS project_id, p.code
          FROM inbox_attachments a JOIN inbox_items i ON i.id = a.inbox_item_id JOIN projects p ON p.id = i.project_id
          WHERE i.status = 'rattache' AND a.document_id IS NOT NULL
        UNION ALL
        SELECT 'pv', r.created_at, p.id, p.code FROM intervention_reports r JOIN interventions iv ON iv.id = r.intervention_id JOIN projects p ON p.id = iv.project_id
        UNION ALL
        SELECT 'lien', l.created_at, p.id, p.code FROM external_links l JOIN projects p ON p.id = l.project_id
      ) d LIMIT 20000`;
    const [pending] = inbox ? await tx`SELECT count(*)::int AS n, min(received_at) AS oldest FROM inbox_items WHERE owner_id = ${u.userId} AND status = 'a_traiter'` : [];
    return { docs: docs as unknown as { kind: string; day: string; project_id: string; code: string }[], pending };
  });

  const docs = data.docs;
  const last30 = docs.filter((d) => d.day >= d30).length;
  const prev30 = docs.filter((d) => d.day >= d60 && d.day < d30).length;
  const trend = trendPct(last30, prev30);
  const perWeek = (w: string) => docs.filter((d) => d.day >= w && d.day < addDays(w, 7)).length;
  const wLabel = (w: string) => fmt.dateTime(new Date(`${w}T12:00:00Z`), { day: "numeric", month: "short", timeZone: "UTC" });
  const byKind = KINDS.map((k) => ({ key: k, n: docs.filter((d) => d.kind === k).length }));
  const n = (k: string) => byKind.find((b) => b.key === k)?.n ?? 0;
  const byProject = [...docs.reduce((m, d) => m.set(d.project_id, { code: d.code, n: (m.get(d.project_id)?.n ?? 0) + 1 }), new Map<string, { code: string; n: number }>())]
    .sort((a, b) => b[1].n - a[1].n).slice(0, 6);
  const projMax = Math.max(...byProject.map(([, p]) => p.n), 0);
  const pendingN = Number(data.pending?.n ?? 0);
  const oldestDays = data.pending?.oldest ? Math.max(0, Math.floor((new Date(`${today}T23:59:59Z`).getTime() - new Date(String(data.pending.oldest)).getTime()) / 86_400_000)) : 0;

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t("documentsDash.total")} value={fmt.number(docs.length)} sub={t("documentsDash.totalSub", { projects: new Set(docs.map((d) => d.project_id)).size })} />
        <StatTile label={t("documentsDash.added")} value={fmt.number(last30)} sub={t("documentsDash.addedSub")}
          trend={trend === null ? null : { text: t("documentsDash.vsPrev", { pct: trend > 0 ? `+${trend}` : String(trend) }), tone: "neutral" }}>
          <MiniBars label={t("documentsDash.addedChart")} points={weeks.map((w) => ({ key: w, label: wLabel(w), value: perWeek(w), title: t("documentsDash.weekTitle", { date: wLabel(w), n: perWeek(w) }) }))} />
        </StatTile>
        <StatTile label={t("documentsDash.pv")} value={fmt.number(n("pv"))} href="/biomedical?view=interventions" sub={t("documentsDash.pvSub")} />
        {inbox ? (
          <StatTile label={t("documentsDash.pending")} value={fmt.number(pendingN)} href="/inbox?view=a_traiter"
            sub={pendingN > 0 ? t("documentsDash.pendingSub", { days: oldestDays }) : t("documentsDash.pendingNone")}
            trend={pendingN > 0 ? { text: t("documentsDash.toAttach"), tone: "warn" } : null} />
        ) : (
          <StatTile label={t("documentsDash.links")} value={fmt.number(n("lien"))} sub={t("documentsDash.linksSub")} />
        )}
      </div>
      <div className="mb-4 grid gap-4 lg:grid-cols-5">
        <Panel id="documents-projets" title={t("documentsDash.byProject")} className="lg:col-span-3">
          {byProject.length === 0 ? <p className="text-sm text-muted">{t("resources.documentsEmpty")}</p> : (
            <ul className="space-y-2" aria-label={t("documentsDash.byProjectChart")}>
              {byProject.map(([id, p]) => (
                <li key={id} className="text-sm" title={`${p.code} : ${p.n}`}>
                  <Link href={`/projects/${id}?tab=documents`} className="flex justify-between gap-2 hover:underline">
                    <span className="font-mono text-xs text-fg">{p.code}</span><span className="tabular-nums text-fg">{p.n}</span></Link>
                  <span className="mt-1 block h-2.5 rounded-r bg-surface-2"><span className="block h-2.5 rounded-r bg-accent" style={{ width: `${projMax > 0 ? Math.max(3, (p.n / projMax) * 100) : 0}%` }} /></span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel id="documents-types" title={t("documentsDash.byKind")} className="lg:col-span-2">
          {docs.length === 0 ? <p className="text-sm text-muted">{t("resources.documentsEmpty")}</p> : <>
            <Segments label={t("documentsDash.byKindChart")} parts={byKind.map((k) => ({ key: k.key, value: k.n, className: KIND_CLASS[k.key], title: `${t(`resources.docKind.${k.key}`)} : ${k.n}` }))} />
            <Legend items={byKind.map((k) => ({ label: `${t(`resources.docKind.${k.key}`)} (${k.n})`, className: KIND_CLASS[k.key] }))} />
            <p className="mt-2 text-xs text-muted">{t("documentsDash.byKindSub")}</p>
          </>}
        </Panel>
      </div>
      <h2 className="mb-2 text-base font-semibold">{t("documentsDash.list")}</h2>
    </>
  );
}
